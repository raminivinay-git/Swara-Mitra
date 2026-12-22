'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getConfig } = require('../config');

/**
 * Validates and normalizes Indian mobile numbers to E.164 (+91XXXXXXXXXX).
 * Accepts:
 *   +91 98765 43210, +919876543210, 919876543210, 09876543210, 9876543210
 * Indian mobile subscriber numbers must start with 6, 7, 8, or 9 and be 10 digits.
 */
function normalizeIndianMobile(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const digits = String(raw).replace(/[^0-9]/g, '');
  let subscriber = '';
  if (digits.length === 10) {
    subscriber = digits;
  } else if (digits.length === 11 && digits.startsWith('0')) {
    subscriber = digits.slice(1);
  } else if (digits.length === 12 && digits.startsWith('91')) {
    subscriber = digits.slice(2);
  } else {
    return null;
  }
  if (!/^[6-9]\d{9}$/.test(subscriber)) {
    return null;
  }
  return `+91${subscriber}`;
}

function readStore() {
  const file = getConfig().dataFile;
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(file)) {
    const initial = { contacts: [], emergencies: {} };
    fs.writeFileSync(file, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      contacts: Array.isArray(parsed.contacts) ? parsed.contacts : [],
      emergencies: parsed.emergencies && typeof parsed.emergencies === 'object' ? parsed.emergencies : {},
      emotionWatchNotifications: Array.isArray(parsed.emotionWatchNotifications) ? parsed.emotionWatchNotifications : []
    };
  } catch {
    return { contacts: [], emergencies: {} };
  }
}

function writeStore(store) {
  const file = getConfig().dataFile;
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(file, JSON.stringify(store, null, 2), 'utf8');
}

function listContacts() {
  const store = readStore();
  return store.contacts.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
}

function addContact({ name, phone, relation = '', isPrimary = false }) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName || cleanName.length > 80) {
    return { error: 'Contact name is required (max 80 characters).', statusCode: 400 };
  }
  const normalizedPhone = normalizeIndianMobile(phone);
  if (!normalizedPhone) {
    return { error: 'Invalid Indian mobile number. Enter a valid 10-digit mobile number with +91 (starting with 6–9).', statusCode: 400 };
  }

  const store = readStore();
  const duplicate = store.contacts.find((c) => c.phone === normalizedPhone);
  if (duplicate) {
    return { error: 'A contact with this mobile number already exists.', statusCode: 409 };
  }

  const shouldBePrimary = Boolean(isPrimary) || store.contacts.length === 0;
  if (shouldBePrimary) {
    store.contacts.forEach((c) => { c.isPrimary = false; });
  }

  const contact = {
    id: 'ct_' + crypto.randomBytes(6).toString('hex'),
    name: cleanName,
    phone: normalizedPhone,
    relation: typeof relation === 'string' ? relation.trim().slice(0, 60) : '',
    isPrimary: shouldBePrimary,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  store.contacts.push(contact);
  writeStore(store);
  return { contact, statusCode: 201 };
}

function updateContact(id, { name, phone, relation, isPrimary }) {
  const store = readStore();
  const idx = store.contacts.findIndex((c) => c.id === id);
  if (idx === -1) {
    return { error: 'Contact not found.', statusCode: 404 };
  }
  const existing = store.contacts[idx];

  if (name !== undefined) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName || cleanName.length > 80) {
      return { error: 'Contact name cannot be empty (max 80 characters).', statusCode: 400 };
    }
    existing.name = cleanName;
  }

  if (phone !== undefined) {
    const normalizedPhone = normalizeIndianMobile(phone);
    if (!normalizedPhone) {
      return { error: 'Invalid Indian mobile number. Use +91 followed by a valid 10-digit number starting with 6–9.', statusCode: 400 };
    }
    const conflict = store.contacts.find((c) => c.id !== id && c.phone === normalizedPhone);
    if (conflict) {
      return { error: 'Another contact already uses this mobile number.', statusCode: 409 };
    }
    existing.phone = normalizedPhone;
  }

  if (relation !== undefined) {
    existing.relation = typeof relation === 'string' ? relation.trim().slice(0, 60) : '';
  }

  if (isPrimary === true) {
    store.contacts.forEach((c) => { c.isPrimary = c.id === id; });
  }

  existing.updatedAt = new Date().toISOString();
  writeStore(store);
  return { contact: existing, statusCode: 200 };
}

function setPrimaryContact(id) {
  return updateContact(id, { isPrimary: true });
}

function deleteContact(id) {
  const store = readStore();
  const idx = store.contacts.findIndex((c) => c.id === id);
  if (idx === -1) {
    return { error: 'Contact not found.', statusCode: 404 };
  }
  const [removed] = store.contacts.splice(idx, 1);
  if (removed.isPrimary && store.contacts.length > 0) {
    store.contacts[0].isPrimary = true;
  }
  writeStore(store);
  return { deleted: removed, statusCode: 200 };
}

module.exports = {
  normalizeIndianMobile,
  readStore,
  writeStore,
  listContacts,
  addContact,
  updateContact,
  setPrimaryContact,
  deleteContact
};
