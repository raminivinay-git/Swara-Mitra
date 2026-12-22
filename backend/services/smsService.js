'use strict';

const crypto = require('crypto');
const { getConfig } = require('../config');
const { normalizeIndianMobile } = require('./contactService');

function formatEmergencySmsText({ userName, eventId, timestamp, location }) {
  const who = userName && userName.trim() ? `${userName.trim()} needs` : 'I need';
  const locPart = location && location.available && location.mapsUrl
    ? `My current location: ${location.mapsUrl}${location.accuracy != null ? ` (accuracy ±${location.accuracy}m)` : ''}.`
    : 'Current GPS location was unavailable at the time of alert.';
  return `EMERGENCY ALERT! ${who} immediate assistance. This alert was sent through SwaraMitra (Event ID: ${eventId}, Time: ${timestamp}). ${locPart} Please contact me or arrange immediate help.`;
}

/**
 * Sends a single emergency SMS via MSG91 Flow API v5 (India DLT) or Exotel SMS API,
 * or returns a structured mock response when TEST_MODE / testMode is enabled.
 * Never claims success unless the provider explicitly confirms acceptance.
 */
async function sendEmergencySms({
  contact,
  userName = '',
  eventId,
  timestamp,
  location,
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
      provider: cfg.sms.provider,
      error: 'Invalid Indian +91 mobile number.'
    };
  }

  const message = formatEmergencySmsText({ userName, eventId, timestamp, location });
  const useMock = Boolean(testMode) || cfg.testMode || cfg.sms.provider === 'mock';

  if (useMock) {
    if (simulateScenario === 'sms_failed') {
      return {
        contactId: contact.id,
        contactName: contact.name,
        phone: cleanPhone,
        ok: false,
        status: 'failed',
        provider: 'mock',
        mock: true,
        error: 'Simulated SMS provider rejection (DLT template or carrier failure).',
        messagePreview: message
      };
    }
    return {
      contactId: contact.id,
      contactName: contact.name,
      phone: cleanPhone,
      ok: true,
      status: 'accepted',
      provider: 'mock',
      mock: true,
      providerRequestId: 'mock_sms_' + crypto.randomBytes(6).toString('hex'),
      messagePreview: message
    };
  }

  // --- MSG91 Official Flow API v5 (India DLT compliant) ---
  if (cfg.sms.provider === 'msg91') {
    if (!cfg.sms.apiKey || !cfg.sms.senderId || !cfg.sms.templateId) {
      return {
        contactId: contact.id,
        contactName: contact.name,
        phone: cleanPhone,
        ok: false,
        status: 'failed',
        provider: 'msg91',
        error: 'MSG91 is not fully configured. Set SMS_API_KEY, SMS_SENDER_ID, and DLT-approved SMS_TEMPLATE_ID in backend .env.'
      };
    }

    const mobileDigits = cleanPhone.replace(/^\+/, ''); // MSG91 expects 91XXXXXXXXXX
    const payload = {
      template_id: cfg.sms.templateId,
      sender: cfg.sms.senderId,
      short_url: '0',
      recipients: [
        {
          mobiles: mobileDigits,
          user_name: userName || 'SwaraMitra User',
          event_id: eventId,
          alert_time: timestamp,
          location_url: location && location.available ? location.mapsUrl : 'Location unavailable'
        }
      ]
    };

    try {
      const response = await fetch('https://control.msg91.com/api/v5/flow/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          authkey: cfg.sms.apiKey
        },
        body: JSON.stringify(payload)
      });
      const data = await response.json().catch(() => ({}));
      const accepted = response.ok && (data.type === 'success' || Boolean(data.request_id));
      return {
        contactId: contact.id,
        contactName: contact.name,
        phone: cleanPhone,
        ok: accepted,
        status: accepted ? 'accepted' : 'failed',
        provider: 'msg91',
        httpStatus: response.status,
        providerRequestId: data.request_id || data.message || null,
        error: accepted ? null : (data.message || `MSG91 returned HTTP ${response.status}`)
      };
    } catch (err) {
      return {
        contactId: contact.id,
        contactName: contact.name,
        phone: cleanPhone,
        ok: false,
        status: 'failed',
        provider: 'msg91',
        error: `Network error contacting MSG91: ${err.message}`
      };
    }
  }

  // --- Exotel Official SMS API (India DLT compliant) ---
  if (cfg.sms.provider === 'exotel') {
    if (!cfg.sms.apiKey || !cfg.voice.apiSecret || !cfg.voice.accountSid || !cfg.sms.senderId) {
      return {
        contactId: contact.id,
        contactName: contact.name,
        phone: cleanPhone,
        ok: false,
        status: 'failed',
        provider: 'exotel',
        error: 'Exotel SMS is not fully configured. Set SMS_API_KEY, VOICE_API_SECRET, VOICE_ACCOUNT_SID, SMS_SENDER_ID, and SMS_DLT_ENTITY_ID in backend .env.'
      };
    }

    const endpoint = `https://${cfg.voice.subdomain}/v1/Accounts/${encodeURIComponent(cfg.voice.accountSid)}/Sms/send.json`;
    const authHeader = 'Basic ' + Buffer.from(`${cfg.sms.apiKey}:${cfg.voice.apiSecret}`).toString('base64');
    const form = new URLSearchParams({
      From: cfg.sms.senderId,
      To: cleanPhone,
      Body: message
    });
    if (cfg.sms.dltEntityId) form.set('DltEntityId', cfg.sms.dltEntityId);
    if (cfg.sms.templateId) form.set('DltTemplateId', cfg.sms.templateId);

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
      const sid = data && data.SMSMessage && data.SMSMessage.Sid;
      const accepted = response.ok && Boolean(sid);
      return {
        contactId: contact.id,
        contactName: contact.name,
        phone: cleanPhone,
        ok: accepted,
        status: accepted ? 'accepted' : 'failed',
        provider: 'exotel',
        httpStatus: response.status,
        providerRequestId: sid || null,
        error: accepted ? null : ((data.RestException && data.RestException.Message) || `Exotel SMS returned HTTP ${response.status}`)
      };
    } catch (err) {
      return {
        contactId: contact.id,
        contactName: contact.name,
        phone: cleanPhone,
        ok: false,
        status: 'failed',
        provider: 'exotel',
        error: `Network error contacting Exotel SMS: ${err.message}`
      };
    }
  }

  return {
    contactId: contact.id,
    contactName: contact.name,
    phone: cleanPhone,
    ok: false,
    status: 'failed',
    provider: cfg.sms.provider,
    error: `Unsupported SMS_PROVIDER: ${cfg.sms.provider}. Use msg91, exotel, or mock.`
  };
}

module.exports = { formatEmergencySmsText, sendEmergencySms };
