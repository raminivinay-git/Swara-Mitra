'use strict';

const http = require('http');
const { URL } = require('url');
const { getConfig, getProviderReadiness } = require('./config');
const contactService = require('./services/contactService');
const emergencyService = require('./services/emergencyService');
const emotionWatchService = require('./services/emotionWatchService');

const MAX_BODY_BYTES = 64 * 1024;
const rateBuckets = new Map();

function checkRateLimit(clientKey, limit = 60, windowMs = 60 * 1000) {
  const now = Date.now();
  const bucket = rateBuckets.get(clientKey) || { count: 0, resetAt: now + windowMs };
  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + windowMs;
  }
  bucket.count += 1;
  rateBuckets.set(clientKey, bucket);
  return {
    allowed: bucket.count <= limit,
    remaining: Math.max(0, limit - bucket.count),
    resetAt: bucket.resetAt
  };
}

function sendJson(res, statusCode, body, originHeader) {
  const cfg = getConfig();
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  };
  if (originHeader && (cfg.allowedOrigins.length === 0 || cfg.allowedOrigins.includes(originHeader))) {
    headers['Access-Control-Allow-Origin'] = originHeader;
    headers['Access-Control-Allow-Methods'] = 'GET,POST,PUT,DELETE,OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
  }
  res.writeHead(statusCode, headers);
  res.end(JSON.stringify(body));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      const ct = (req.headers['content-type'] || '').toLowerCase();
      if (ct.includes('application/x-www-form-urlencoded')) {
        return resolve(Object.fromEntries(new URLSearchParams(raw)));
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function isAuthorized(req) {
  const cfg = getConfig();
  if (!cfg.apiToken) return true; // If no token configured in local dev, allow; in production SWARAMITRA_API_TOKEN must be set
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return false;
  const provided = auth.slice(7).trim();
  return provided.length > 0 && provided === cfg.apiToken;
}

function createServer() {
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    if (req.method === 'OPTIONS') {
      return sendJson(res, 204, {}, origin);
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';
    const ip = req.socket.remoteAddress || 'unknown';

    // Rate limiting (stricter for emergency trigger endpoints)
    const isEmergencyWrite = pathname.startsWith('/api/emergencies') && req.method === 'POST';
    const rl = checkRateLimit(`${ip}:${isEmergencyWrite ? 'emg' : 'api'}`, isEmergencyWrite ? 15 : 100, 60 * 1000);
    if (!rl.allowed) {
      return sendJson(res, 429, { error: 'Too many requests. Please wait before retrying.' }, origin);
    }

    // Public health check (never exposes credentials)
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        status: 'ok',
        service: 'swaramitra-emergency-backend',
        readiness: getProviderReadiness()
      }, origin);
    }

    // Exotel Voice Status Webhook (no Bearer token, validated by CallSid lookup)
    if (req.method === 'POST' && pathname === '/api/webhooks/exotel/status') {
      try {
        const body = await parseBody(req);
        const result = emergencyService.recordVoiceWebhookStatus({
          callSid: body.CallSid || body.callSid,
          status: body.Status || body.status,
          customField: body.CustomField || body.customField
        });
        return sendJson(res, 200, result, origin);
      } catch (err) {
        return sendJson(res, 400, { error: err.message }, origin);
      }
    }

    // Require Bearer token for all /api/* routes when SWARAMITRA_API_TOKEN is set
    if (pathname.startsWith('/api/') && !isAuthorized(req)) {
      return sendJson(res, 401, { error: 'Unauthorized. Provide a valid Authorization: Bearer <token> header.' }, origin);
    }

    let body = {};
    if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
      try {
        body = await parseBody(req);
      } catch (err) {
        const code = err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        return sendJson(res, code, { error: err.message === 'PAYLOAD_TOO_LARGE' ? 'Request payload too large.' : 'Invalid JSON request body.' }, origin);
      }
    }

    // --- Contacts Endpoints ---
    if (req.method === 'GET' && pathname === '/api/contacts') {
      return sendJson(res, 200, { contacts: contactService.listContacts() }, origin);
    }

    if (req.method === 'POST' && pathname === '/api/contacts') {
      const result = contactService.addContact(body);
      return sendJson(res, result.statusCode, result.error ? { error: result.error } : { contact: result.contact }, origin);
    }

    const contactPrimaryMatch = pathname.match(/^\/api\/contacts\/([^/]+)\/primary$/);
    if (req.method === 'POST' && contactPrimaryMatch) {
      const result = contactService.setPrimaryContact(decodeURIComponent(contactPrimaryMatch[1]));
      return sendJson(res, result.statusCode, result.error ? { error: result.error } : { contact: result.contact }, origin);
    }

    const contactIdMatch = pathname.match(/^\/api\/contacts\/([^/]+)$/);
    if (contactIdMatch) {
      const id = decodeURIComponent(contactIdMatch[1]);
      if (req.method === 'PUT') {
        const result = contactService.updateContact(id, body);
        return sendJson(res, result.statusCode, result.error ? { error: result.error } : { contact: result.contact }, origin);
      }
      if (req.method === 'DELETE') {
        const result = contactService.deleteContact(id);
        return sendJson(res, result.statusCode, result.error ? { error: result.error } : { deleted: result.deleted }, origin);
      }
    }

    // --- Emergency Endpoints ---
    if (req.method === 'POST' && pathname === '/api/emergencies/trigger') {
      const result = await emergencyService.triggerEmergency(body);
      return sendJson(res, result.statusCode, result.error ? { error: result.error } : result, origin);
    }

    const emgSmsMatch = pathname.match(/^\/api\/emergencies\/([^/]+)\/sms$/);
    if (req.method === 'POST' && emgSmsMatch) {
      const result = await emergencyService.sendEventSms(decodeURIComponent(emgSmsMatch[1]), body);
      return sendJson(res, result.statusCode, result.error ? { error: result.error } : result, origin);
    }

    const emgCallMatch = pathname.match(/^\/api\/emergencies\/([^/]+)\/call$/);
    if (req.method === 'POST' && emgCallMatch) {
      const result = await emergencyService.initiateEventCall(decodeURIComponent(emgCallMatch[1]), body);
      return sendJson(res, result.statusCode, result.error ? { error: result.error } : result, origin);
    }

    const emgLocMatch = pathname.match(/^\/api\/emergencies\/([^/]+)\/location$/);
    if (req.method === 'PUT' && emgLocMatch) {
      const result = emergencyService.updateEmergencyLocation(decodeURIComponent(emgLocMatch[1]), body);
      return sendJson(res, result.statusCode, result.error ? { error: result.error, location: result.location } : result, origin);
    }

    const emgEndMatch = pathname.match(/^\/api\/emergencies\/([^/]+)\/end$/);
    if (req.method === 'POST' && emgEndMatch) {
      const result = emergencyService.endEmergencySession(decodeURIComponent(emgEndMatch[1]));
      return sendJson(res, result.statusCode, result.error ? { error: result.error } : result, origin);
    }

    const emgGetMatch = pathname.match(/^\/api\/emergencies\/([^/]+)$/);
    if (req.method === 'GET' && emgGetMatch) {
      const result = emergencyService.getEmergencyEvent(decodeURIComponent(emgGetMatch[1]));
      return sendJson(res, result.statusCode, result.error ? { error: result.error } : result, origin);
    }

    // --- Emotion Watch Caretaker Notification Endpoint (Text-Only, No Images/Biometrics) ---
    if (req.method === 'POST' && pathname === '/api/emotion-watch/notify') {
      const forbiddenKeys = ['image', 'frame', 'photo', 'video', 'biometric', 'landmarks', 'imageData'];
      if (forbiddenKeys.some((k) => Object.prototype.hasOwnProperty.call(body, k))) {
        return sendJson(res, 400, { error: 'Privacy policy violation: camera frames, images, and biometric data are never accepted.' }, origin);
      }
      const result = await emotionWatchService.notifyCaretaker(body);
      return sendJson(res, result.statusCode, result.error ? { error: result.error, cooldownRemainingSec: result.cooldownRemainingSec } : result, origin);
    }

    return sendJson(res, 404, { error: 'Endpoint not found.' }, origin);
  });
}

if (require.main === module) {
  const cfg = getConfig();
  const server = createServer();
  server.listen(cfg.port, () => {
    console.log(`SwaraMitra Emergency Backend listening on port ${cfg.port} (TEST_MODE=${cfg.testMode})`);
  });
}

module.exports = { createServer, checkRateLimit };
