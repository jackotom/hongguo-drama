// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const SOURCE_IDS = Object.freeze(['app_race', 'app', 'web']);
const DEFAULT_USER_SOURCE_ORDER = Object.freeze(['app_race', 'app', 'web']);
const DEFAULT_USER_DISABLED_SOURCES = Object.freeze([]);
const LOCKED_SOURCE_IDS = Object.freeze([]);
let activeOrder = [...SOURCE_IDS];
let disabledSources = [];

function normalizeSourceOrder(input) {
  const requested = Array.isArray(input) ? input.map(String) : [];
  const order = [];
  for (const id of requested) {
    if (SOURCE_IDS.includes(id) && !order.includes(id)) order.push(id);
  }
  for (const id of SOURCE_IDS) if (!order.includes(id)) order.push(id);
  return order;
}

function normalizeUserSourceOrder(input) {
  return normalizeSourceOrder(input);
}

function normalizeDisabledSources(input, orderInput = activeOrder) {
  const order = normalizeSourceOrder(orderInput);
  const requested = Array.isArray(input) ? input.map(String) : [];
  const disabled = [];
  for (const id of requested) {
    if (SOURCE_IDS.includes(id) && !disabled.includes(id)) {
      disabled.push(id);
    }
  }
  if (disabled.length >= SOURCE_IDS.length) {
    const keepId = order[0] || SOURCE_IDS[0];
    return disabled.filter(id => id !== keepId);
  }
  return disabled;
}

function setSourceOrder(value) {
  activeOrder = normalizeSourceOrder(value);
  disabledSources = normalizeDisabledSources(disabledSources, activeOrder);
  return [...activeOrder];
}

function getSourceOrder() {
  return [...activeOrder];
}

function setDisabledSources(value, orderInput = activeOrder) {
  disabledSources = normalizeDisabledSources(value, orderInput);
  return [...disabledSources];
}

function getDisabledSources() {
  return [...disabledSources];
}

function getEnabledSourceOrder(orderInput = activeOrder, disabledInput = disabledSources) {
  const order = normalizeSourceOrder(orderInput);
  const disabledSet = new Set(normalizeDisabledSources(disabledInput, order));
  const enabled = order.filter(id => !disabledSet.has(id));
  return enabled.length > 0 ? enabled : [order[0] || SOURCE_IDS[0]];
}

module.exports = {
  SOURCE_IDS,
  DEFAULT_USER_SOURCE_ORDER,
  DEFAULT_USER_DISABLED_SOURCES,
  LOCKED_SOURCE_IDS,
  normalizeSourceOrder,
  normalizeUserSourceOrder,
  normalizeDisabledSources,
  setSourceOrder,
  getSourceOrder,
  setDisabledSources,
  getDisabledSources,
  getEnabledSourceOrder,
};
