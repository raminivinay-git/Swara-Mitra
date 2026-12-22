'use strict';

const crypto = require('crypto');
const { getConfig } = require('../config');
const { normalizeIndianMobile } = require('./contactService');

const VOICE_ANNOUNCEMENT_SCRIPT =
  'This is an emergency alert from SwaraMitra. The user needs immediate assistance. Please check the emergency SMS for their location.';

/**
 * Initiates an outbound automated voice call via Exotel Connect-to-Flow API,
 * or returns a structured mock response when TEST_MODE / testMode is enabled.
 * Never claims the call was answered/connected — only records provider initiation status.
 */
async function initiateEmergencyCall({
  contact,
  eventId,
  testMode = false,
  simulateScenario = 'normal'
}) {
  const cfg = getConfig();
  const cleanPhone = normalizeIndianMobile(contact && contact.phone);
  if (!cleanPhone) {
    return {
      contactId: contact ? contact.id : null,
      contactName: contact ? contact.name : 'Unknown',
      phone: contact ? contact.phone : '',
      ok: false,
      status: 'failed',
      provider: cfg.voice.provider,
      error: 'Invalid Indian +91 mobile number.'
    };
  }

  const useMock = Boolean(testMode) || cfg.testMode || cfg.voice.provider === 'mock';

  if (useMock) {
    if (simulateScenario === 'call_failed') {
      return {
        contactId: contact.id,
        contactName: contact.name,
        phone: cleanPhone,
        ok: false,
        status: 'failed',
        provider: 'mock',
        mock: true,
        error: 'Simulated voice provider failure (carrier busy or account restriction).',
        announcementScript: VOICE_ANNOUNCEMENT_SCRIPT
      };
    }
    return {
      contactId: contact.id,
      contactName: contact.name,
      phone: cleanPhone,
      ok: true,
      status: 'initiated',
      provider: 'mock',
      mock: true,
      callSid: 'mock_call_' + crypto.randomBytes(6).toString('hex'),
      announcementScript: VOICE_ANNOUNCEMENT_SCRIPT
    };
  }

  // --- Exotel Official Outbound Voice Connect-to-Flow API (India) ---
  if (cfg.voice.provider === 'exotel') {
    if (!cfg.voice.apiKey || !cfg.voice.apiSecret || !cfg.voice.accountSid || !cfg.voice.fromNumber || !cfg.voice.appId) {
      return {
        contactId: contact.id,
        contactName: contact.name,
        phone: cleanPhone,
        ok: false,
        status: 'failed',
        provider: 'exotel',
        error: 'Exotel Voice is not fully configured. Set VOICE_API_KEY, VOICE_API_SECRET, VOICE_ACCOUNT_SID, VOICE_FROM_NUMBER, and VOICE_APP_ID in backend .env.'
      };
    }

    const endpoint = `https://${cfg.voice.subdomain}/v1/Accounts/${encodeURIComponent(cfg.voice.accountSid)}/Calls/connect.json`;
    const authHeader = 'Basic ' + Buffer.from(`${cfg.voice.apiKey}:${cfg.voice.apiSecret}`).toString('base64');
    const flowUrl = `http://my.exotel.com/${encodeURIComponent(cfg.voice.accountSid)}/exoml/start_voice/${encodeURIComponent(cfg.voice.appId)}`;

    const form = new URLSearchParams({
      From: cleanPhone,
      CallerId: cfg.voice.fromNumber,
      Url: flowUrl,
      CallType: 'trans',
      CustomField: eventId
    });
    if (cfg.voice.publicBaseUrl) {
      form.set('StatusCallback', `${cfg.voice.publicBaseUrl}/api/webhooks/exotel/status`);
      form.set('StatusCallbackEvents[0]', 'terminal');
    }

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: form.toString()
      });
      const data = await response.json().catch(() => ({}));
      const callSid = data && data.Call && data.Call.Sid;
      const initiated = response.ok && Boolean(callSid);
      return {
        contactId: contact.id,
        contactName: contact.name,
        phone: cleanPhone,
        ok: initiated,
        status: initiated ? 'initiated' : 'failed',
        provider: 'exotel',
        httpStatus: response.status,
        callSid: callSid || null,
        error: initiated ? null : ((data.RestException && data.RestException.Message) || `Exotel Voice returned HTTP ${response.status}`)
      };
    } catch (err) {
      return {
        contactId: contact.id,
        contactName: contact.name,
        phone: cleanPhone,
        ok: false,
        status: 'failed',
        provider: 'exotel',
        error: `Network error contacting Exotel Voice: ${err.message}`
      };
    }
  }

  return {
    contactId: contact.id,
    contactName: contact.name,
    phone: cleanPhone,
    ok: false,
    status: 'failed',
    provider: cfg.voice.provider,
    error: `Unsupported VOICE_PROVIDER: ${cfg.voice.provider}. Use exotel or mock.`
  };
}

module.exports = { VOICE_ANNOUNCEMENT_SCRIPT, initiateEmergencyCall };
