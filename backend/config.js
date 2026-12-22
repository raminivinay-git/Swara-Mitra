'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Lightweight zero-dependency .env loader.
 * Loads KEY=VALUE pairs from backend/.env into process.env without overriding
 * variables already set by the host environment.
 */
function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

function getConfig() {
  return {
    port: Number(process.env.PORT) || 3001,
    allowedOrigins: (process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    apiToken: (process.env.SWARAMITRA_API_TOKEN || '').trim(),
    testMode: String(process.env.TEST_MODE || 'true').toLowerCase() === 'true',

    sms: {
      provider: (process.env.SMS_PROVIDER || 'msg91').trim().toLowerCase(),
      apiKey: (process.env.SMS_API_KEY || '').trim(),
      senderId: (process.env.SMS_SENDER_ID || '').trim(),
      templateId: (process.env.SMS_TEMPLATE_ID || '').trim(),
      dltEntityId: (process.env.SMS_DLT_ENTITY_ID || '').trim()
    },

    voice: {
      provider: (process.env.VOICE_PROVIDER || 'exotel').trim().toLowerCase(),
      apiKey: (process.env.VOICE_API_KEY || '').trim(),
      apiSecret: (process.env.VOICE_API_SECRET || '').trim(),
      accountSid: (process.env.VOICE_ACCOUNT_SID || '').trim(),
      subdomain: (process.env.VOICE_SUBDOMAIN || 'api.exotel.com').trim(),
      fromNumber: (process.env.VOICE_FROM_NUMBER || '').trim(),
      appId: (process.env.VOICE_APP_ID || '').trim(),
      publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '')
    },

    dataFile: process.env.SWARAMITRA_DATA_FILE || path.join(__dirname, 'data', 'store.json')
  };
}

function getProviderReadiness() {
  const cfg = getConfig();
  const smsMissing = [];
  if (cfg.sms.provider !== 'mock') {
    if (!cfg.sms.apiKey) smsMissing.push('SMS_API_KEY');
    if (!cfg.sms.senderId) smsMissing.push('SMS_SENDER_ID');
    if (cfg.sms.provider === 'msg91' && !cfg.sms.templateId) smsMissing.push('SMS_TEMPLATE_ID');
  }

  const voiceMissing = [];
  if (cfg.voice.provider !== 'mock') {
    if (!cfg.voice.apiKey) voiceMissing.push('VOICE_API_KEY');
    if (!cfg.voice.apiSecret) voiceMissing.push('VOICE_API_SECRET');
    if (!cfg.voice.accountSid) voiceMissing.push('VOICE_ACCOUNT_SID');
    if (!cfg.voice.fromNumber) voiceMissing.push('VOICE_FROM_NUMBER');
    if (!cfg.voice.appId) voiceMissing.push('VOICE_APP_ID');
  }

  return {
    testMode: cfg.testMode,
    sms: {
      provider: cfg.sms.provider,
      configured: smsMissing.length === 0,
      missingEnvVars: smsMissing
    },
    voice: {
      provider: cfg.voice.provider,
      configured: voiceMissing.length === 0,
      missingEnvVars: voiceMissing
    }
  };
}

module.exports = { getConfig, getProviderReadiness };
