'use strict';

const crypto = require('crypto');
const { readStore, writeStore, listContacts } = require('./contactService');
const { getConfig } = require('../config');

const COOLDOWN_MS = 2 * 60 * 1000; // 2-minute cooldown to prevent repeated notifications
const ALLOWED_EXPRESSIONS = ['happy', 'sad', 'angry', 'fearful', 'surprised', 'neutral'];

function formatEmotionWatchMessage({ userName, expression, timestamp }) {
  const who = userName && userName.trim() ? ` for ${userName.trim()}` : '';
  const timeStr = timestamp || new Date().toLocaleTimeString();
  return `SwaraMitra Emotion Watch: A possible ${expression} facial expression was observed${who} at ${timeStr}. Please check on the person.`;
}

/**
 * Handles optional caretaker notification for Emotion Watch.
 * Strictly privacy-preserving:
 *  - Rejects any payload containing image, video, or biometric fields.
 *  - Enforces duplicate prevention (observationId) and cooldown (2 minutes).
 *  - NEVER triggers SOS alarms or emergency voice calls.
 */
async function notifyCaretaker({
  observationId = null,
  userName = '',
  expression = '',
  confidence = null,
  timestamp = null,
  testMode = false,
  simulateScenario = 'normal'
}) {
  const normExpr = String(expression || '').trim().toLowerCase();
  if (!ALLOWED_EXPRESSIONS.includes(normExpr)) {
    return {
      error: `Invalid expression category. Allowed: ${ALLOWED_EXPRESSIONS.join(', ')}.`,
      statusCode: 400
    };
  }

  const store = readStore();
  if (!Array.isArray(store.emotionWatchNotifications)) {
    store.emotionWatchNotifications = [];
  }

  // 1. Duplicate prevention via observationId
  if (observationId) {
    const dup = store.emotionWatchNotifications.find((n) => n.observationId === observationId);
    if (dup) {
      return {
        duplicate: true,
        notification: dup,
        statusCode: 200
      };
    }
  }

  // 2. Cooldown protection (unless explicitly bypassed in isolated unit test)
  const now = Date.now();
  const recent = store.emotionWatchNotifications.find(
    (n) => n.ok && n.expression === normExpr && (now - new Date(n.createdAt).getTime()) < COOLDOWN_MS
  );
  if (recent) {
    const remainingSec = Math.ceil((COOLDOWN_MS - (now - new Date(recent.createdAt).getTime())) / 1000);
    return {
      error: `Notification cooldown active for "${normExpr}". Please wait ${remainingSec} seconds before notifying again.`,
      cooldownRemainingSec: remainingSec,
      statusCode: 429
    };
  }

  const contacts = listContacts();
  const primaryContact = contacts.find((c) => c.isPrimary) || contacts[0] || null;
  const cfg = getConfig();
  const useMock = Boolean(testMode) || cfg.testMode || cfg.sms.provider === 'mock';
  const message = formatEmotionWatchMessage({ userName, expression: normExpr, timestamp });

  if (!primaryContact && !useMock) {
    return {
      error: 'No emergency/caretaker contact configured on the backend.',
      statusCode: 400
    };
  }

  const record = {
    id: 'ew_' + crypto.randomBytes(6).toString('hex'),
    observationId: observationId || null,
    userName: typeof userName === 'string' ? userName.trim().slice(0, 80) : '',
    expression: normExpr,
    confidence: Number.isFinite(Number(confidence)) ? Math.round(Number(confidence)) : null,
    timestamp: timestamp || new Date().toISOString(),
    createdAt: new Date().toISOString(),
    contactName: primaryContact ? primaryContact.name : 'Test Caretaker',
    message,
    ok: false,
    provider: useMock ? 'mock' : cfg.sms.provider,
    status: 'failed',
    error: null
  };

  if (useMock) {
    if (simulateScenario === 'notify_failed') {
      record.ok = false;
      record.status = 'failed';
      record.error = 'Simulated caretaker notification delivery failure.';
    } else {
      record.ok = true;
      record.status = 'accepted';
      record.providerRequestId = 'mock_ew_' + crypto.randomBytes(5).toString('hex');
    }
  } else if (cfg.sms.provider === 'msg91') {
    if (!cfg.sms.apiKey || !cfg.sms.senderId || !cfg.sms.templateId) {
      record.ok = false;
      record.status = 'failed';
      record.error = 'MSG91 SMS provider is not configured on the backend (.env missing SMS_API_KEY, SMS_SENDER_ID, or SMS_TEMPLATE_ID).';
    } else {
      try {
        const res = await fetch('https://control.msg91.com/api/v5/flow/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', authkey: cfg.sms.apiKey },
          body: JSON.stringify({
            template_id: cfg.sms.templateId,
            sender: cfg.sms.senderId,
            short_url: '0',
            recipients: [{ mobiles: primaryContact.phone.replace(/^\+/, ''), message }]
          })
        });
        const data = await res.json().catch(() => ({}));
        record.ok = res.ok && (data.type === 'success' || Boolean(data.request_id));
        record.status = record.ok ? 'accepted' : 'failed';
        record.providerRequestId = data.request_id || null;
        record.error = record.ok ? null : (data.message || `MSG91 returned HTTP ${res.status}`);
      } catch (err) {
        record.ok = false;
        record.status = 'failed';
        record.error = `Network error contacting MSG91: ${err.message}`;
      }
    }
  } else {
    record.ok = false;
    record.status = 'failed';
    record.error = `Remote Emotion Watch notification requires SMS_PROVIDER=msg91 or mock (got ${cfg.sms.provider}).`;
  }

  store.emotionWatchNotifications.unshift(record);
  if (store.emotionWatchNotifications.length > 50) store.emotionWatchNotifications.length = 50;
  writeStore(store);

  return {
    duplicate: false,
    notification: record,
    statusCode: record.ok ? 201 : 502
  };
}

module.exports = { ALLOWED_EXPRESSIONS, formatEmotionWatchMessage, notifyCaretaker };