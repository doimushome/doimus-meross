"use strict";

const os = require("os");
const crypto = require("crypto");

const TIMEOUT = 5000;

const MEROSS_MODELS = {
  MSS110: { type: "switch", name: "Smart Plug", caps: ["on"] },
  MSS210: { type: "switch", name: "Smart Plug", caps: ["on"] },
  MSS310: {
    type: "outlet",
    name: "Smart Plug",
    caps: ["on", "outlet_in_use", "power", "voltage", "current", "energy"],
  },
  MSS425: {
    type: "outlet",
    name: "Smart Strip",
    caps: ["on", "outlet_in_use", "power"],
  },
  MSS620: {
    type: "outlet",
    name: "Smart Plug",
    caps: ["on", "outlet_in_use", "power", "voltage", "current", "energy"],
  },
  MSS120: { type: "switch", name: "Smart Plug USB", caps: ["on"] },
  MSS220: { type: "switch", name: "Smart Plug USB", caps: ["on"] },
  MSS320: { type: "switch", name: "Smart Switch Multi", caps: ["on"] },
  MSS530: { type: "switch", name: "Smart Switch", caps: ["on"] },
  MSS510: { type: "switch", name: "In-Wall Switch", caps: ["on"] },
  MSS710: { type: "humidifier", name: "Diffuser", caps: ["on"] },
  MSL100: { type: "light", name: "Smart Bulb", caps: ["on", "brightness"] },
  MSL120: {
    type: "light",
    name: "Smart Bulb CCT",
    caps: ["on", "brightness", "color_temp"],
  },
  MSL320: {
    type: "light",
    name: "Smart Bulb RGB",
    caps: ["on", "brightness", "color_temp", "hue", "saturation"],
  },
  MSG100: { type: "garage_door", name: "Garage Door", caps: ["on"] },
  MSG200: { type: "garage_door", name: "Garage Door Opener", caps: ["on"] },
  MRS100: { type: "blind", name: "Roller Shutter", caps: ["position"] },
  MTB100: {
    type: "thermostat",
    name: "Thermostat",
    caps: ["temperature", "target_temp"],
  },
};

function classifyModel(model) {
  const key = (model || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return MEROSS_MODELS[key] || null;
}

async function merossRequest(ip, namespace, method, payload, userKey, deviceUuid) {
  const timestamp = Math.floor(Date.now() / 1000);
  const messageId = crypto.randomUUID();
  const header = {
    from: "http://" + ip + "/config",
    messageId,
    namespace,
    method,
    payloadVersion: 1,
    timestamp,
    triggerSrc: "iOSLocal",
  };
  if (deviceUuid) header.uuid = deviceUuid;
  if (userKey) {
    header.sign = crypto
      .createHash("md5")
      .update(messageId + userKey + timestamp)
      .digest("hex");
  }
  const body = JSON.stringify({ header, payload: payload || {} });

  let res;
  try {
    res = await fetch("http://" + ip + "/config", {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch (e) {
    // A timed-out request is a TimeoutError, a refused connection hides
    // behind a generic "fetch failed" — surface the underlying reason.
    if (e.name === "TimeoutError") throw Error("Timeout");
    throw e.cause || e;
  }
  if (res.status !== 200) throw Error("HTTP " + res.status);
  const parsed = await res.json().catch(() => {
    throw Error("Bad JSON");
  });
  if (parsed.header && parsed.header.method === "ERROR") {
    throw Error("Meross error: " + JSON.stringify(parsed.payload));
  }
  return parsed;
}

function parseSystemInfo(res) {
  const all = (res.payload && res.payload.all) || {};
  return {
    digest: all.digest || {},
    hardware: (all.system && all.system.hardware) || {},
  };
}

function getToggle(digest) {
  const t = digest.togglex?.[0] ?? digest.toggle ?? digest.triggerx;
  if (!t) return null;
  return { channel: t.channel || 0, on: t.onoff === 1 };
}

function getLight(digest) {
  if (!digest.light) return null;
  const l = digest.light;
  const s = { on: l.onoff === 1 };
  if (l.brightness !== undefined) s.brightness = l.brightness;
  if (l.temperature !== undefined) s.color_temp = l.temperature;
  if (l.hue !== undefined) s.hue = l.hue;
  if (l.saturation !== undefined) s.saturation = l.saturation;
  return s;
}

function getElectricity(digest) {
  if (!digest.electricity) return null;
  const e = digest.electricity;
  const s = {};
  if (e.power !== undefined) s.power = Math.round((e.power / 1000) * 100) / 100;
  if (e.voltage !== undefined)
    s.voltage = Math.round((e.voltage / 10) * 10) / 10;
  if (e.current !== undefined)
    s.current = Math.round((e.current / 1000) * 100) / 100;
  if (e.energy !== undefined) s.energy = Math.round(e.energy * 100) / 100;
  return s;
}

function getRoller(digest) {
  if (!digest.state || digest.state.position === undefined) return null;
  return { position: digest.state.position };
}

// The digest → device state mapping, shared by the first poll and by the
// registration that precedes it.
function digestState(cat, digest) {
  const update = {};
  if (["switch", "outlet", "garage_door", "humidifier"].includes(cat)) {
    const t = getToggle(digest);
    if (t) {
      update.on = t.on;
      if (cat === "outlet") update.outlet_in_use = t.on;
    }
    const e = getElectricity(digest);
    if (e) Object.assign(update, e);
  } else if (cat === "light") {
    const l = getLight(digest);
    if (l) Object.assign(update, l);
  } else if (cat === "blind") {
    const r = getRoller(digest);
    if (r) Object.assign(update, r);
  } else if (cat === "thermostat") {
    const t = digest.thermostat;
    if (t) {
      if (t.targetTemp !== undefined)
        update.target_temp = Math.round((t.targetTemp / 10) * 10) / 10;
      if (t.temperature !== undefined)
        update.temperature = Math.round((t.temperature / 10) * 10) / 10;
    }
  }
  return update;
}

// Declarative UI descriptors — rendered generically by the mobile app.
function energyDescriptor(caps) {
  const rows = [];
  if (caps.includes("on")) rows.push({ type: "toggle", key: "on", label: "On/Off" });
  if (caps.includes("power")) rows.push({ type: "value", key: "power", label: "Power", unit: "W" });
  if (caps.includes("voltage")) rows.push({ type: "value", key: "voltage", label: "Voltage", unit: "V" });
  if (caps.includes("current")) rows.push({ type: "value", key: "current", label: "Current", unit: "A" });
  if (caps.includes("energy")) rows.push({ type: "value", key: "energy", label: "Energy", unit: "kWh" });
  if (rows.length === 0) return undefined;
  return { ui: { sections: [{ title: "Energy", rows }] } };
}

const thermostatDescriptor = {
  ui: {
    sections: [
      {
        title: "Thermostat",
        rows: [
          {
            type: "stepper",
            key: "target_temp",
            label: "Target temperature",
            min: 5,
            max: 35,
            step: 0.5,
            unit: "celsius",
          },
          {
            type: "value",
            key: "temperature",
            label: "Current temperature",
            unit: "celsius",
          },
        ],
      },
    ],
  },
};

let pollTimer = null;
let pollInFlight = false;
let savedApi = null;
let log = null;
const meta = new Map();

// A command is one request plus the state the device should now report.
async function sendCommand(api, deviceId, m, namespace, payload, update) {
  await merossRequest(m.ip, namespace, "SET", payload, m.userKey, m.uuid);
  api.updateDeviceState(deviceId, update);
}

async function pollOne(deviceId, m, api) {
  try {
    const res = await merossRequest(
      m.ip,
      "Appliance.System.All",
      "GET",
      {},
      m.userKey,
      m.uuid,
    );
    const { digest } = parseSystemInfo(res);
    const cat = m.deviceType;
    const update = digestState(cat, digest);

    if (cat === "thermostat" && digest.thermostat && digest.thermostat.mode) {
      m.thermostatMode = digest.thermostat.mode;
    }

    if (Object.keys(update).length > 0) {
      api.updateDeviceState(deviceId, update);
    }
  } catch (e) {
    log("debug", "Poll error " + deviceId + ": " + e.message);
  }
}

// "192.168.1.50" and "192.168.1.0/24" both name the 192.168.1 range, and a
// bare "192.168.1" is already one — stripping the last octet unconditionally
// would sweep 192.168.0 by mistake.
async function discoverAndRegister(raw, api, userKey) {
  const parts = raw.split(":");
  if (parts.length < 2) {
    log("warn", "Invalid device entry, expected ip:model, got: " + raw);
    return;
  }
  const ip = parts[0].trim();
  const model = parts[1].trim().toUpperCase();
  const classification = classifyModel(model);
  if (!classification) {
    log("warn", "Unknown model: " + model + " at " + ip);
    return;
  }

  let info;
  try {
    info = await merossRequest(ip, "Appliance.System.All", "GET", {}, userKey);
  } catch (e) {
    log("warn", "Device unreachable " + ip + " (" + model + "): " + e.message);
    return;
  }

  const { digest, hardware } = parseSystemInfo(info);

  const mac = (hardware.macAddress || "").replace(/:/g, "").toLowerCase();
  const uuid =
    mac || crypto.createHash("md5").update(ip).digest("hex").slice(0, 16);
  const id = "meross-" + uuid.toLowerCase().replace(/[^a-f0-9]/g, "").slice(0, 16);
  const name = "Meross " + classification.name;

  const cat = classification.type;
  const caps = classification.caps;

  const initialState = digestState(cat, digest);

  api.registerDevice({
    id,
    name,
    type: cat,
    capabilities: caps,
    state: initialState,
    metadata:
    cat === "thermostat"
      ? thermostatDescriptor
      : cat === "outlet"
          ? energyDescriptor(caps)
          : undefined,
  });
  log("info", "Registered " + cat + ": " + name + " (" + model + " @ " + ip + ")");

  meta.set(id, {
    ip,
    userKey,
    uuid,
    deviceType: cat,
  });

}

// Test action: connect with the config the plugin currently holds.
async function testConfig() {
  const config = savedApi.getConfig() || {};
  const devices = (config.devices || []).filter(Boolean);
  const userKey = config.userKey || "";
  if (devices.length === 0) {
    return { ok: false, message: "No Meross devices configured. Add at least one ip:model entry." };
  }

  const reachable = [];
  const unreachable = [];
  for (const raw of devices) {
    const parts = String(raw).split(":");
    const ip = (parts[0] || "").trim();
    const model = (parts[1] || "").trim().toUpperCase();
    const label = model ? `${model} @ ${ip}` : ip;
    if (!ip) {
      unreachable.push(String(raw));
      continue;
    }
    try {
      await merossRequest(ip, "Appliance.System.All", "GET", {}, userKey);
      reachable.push(label);
    } catch {
      unreachable.push(label);
    }
  }
  if (reachable.length === 0) return { ok: false, message: `No Meross device answered: ${unreachable.join(", ")}.` };
  if (unreachable.length > 0) {
    return { ok: true, message: `Connected to ${reachable.join(", ")}. Unreachable: ${unreachable.join(", ")}.` };
  }
  return { ok: true, message: `Connected to ${reachable.join(", ")}.` };
}

// The subnets to try, most likely first. The host's own interfaces name
// the real LAN on a host that shares its network namespace (production runs
// network_mode: host); the well-known home ranges are the fallback for a
// container that only sees a docker bridge.
function detectSubnets() {
  const set = new Set();
  for (const name of Object.keys(os.networkInterfaces())) {
    if (/^(lo|docker\d*|br-|veth|virbr)/.test(name)) continue;
    for (const address of os.networkInterfaces()[name] || []) {
      if (address.family !== "IPv4" && address.family !== 4) continue;
      if (address.internal) continue;
      if (!isPrivateIPv4(address.address)) continue;
      set.add(address.address.replace(/\.\d+$/, ""));
    }
  }
  for (const p of ["192.168.1", "192.168.0", "192.168.2", "10.0.0", "10.0.1"]) {
    set.add(p);
  }
  return Array.from(set);
}

// RFC 1918 private ranges only — a public address is never the LAN.
function isPrivateIPv4(address) {
  const octets = String(address).split(".").map(Number);
  const in10 = octets[0] === 10;
  const in172 = octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31;
  const in192 = octets[0] === 192 && octets[1] === 168;
  return in10 || in172 || in192;
}

// The subnet this process sits on — there is no point sweeping it, the
// devices we are looking for are somewhere else.
function ownSubnet() {
  for (const name of Object.keys(os.networkInterfaces())) {
    for (const iface of os.networkInterfaces()[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        return iface.address.replace(/\.\d+$/, "");
      }
    }
  }
  return null;
}

async function probeMeross(ip, userKey) {
  try {
    const info = await merossRequest(ip, "Appliance.System.All", "GET", {}, userKey);
    // The device reports its own model, which is what a configured entry
    // needs alongside the address ("ip:model").
    const model = String(parseSystemInfo(info).hardware.type || "").trim();
    if (!model) return null;
    return { name: `Meross ${ip} (${model})`, ip, model, value: `${ip}:${model}` };
  } catch {
    return null;
  }
}

// The hub gives a plugin action 20s to answer, so the sweep is given a
// budget inside it. The startup path passes a longer one, since it is not
// bound by the action timeout.
const DEFAULT_BUDGET_MS = 14000;

async function discoverMerossCandidates(userKey, budgetMs = DEFAULT_BUDGET_MS) {
  const own = ownSubnet();
  const prefixes = detectSubnets().filter((p) => p !== own);

  const BATCH = 32;
  const deadline = Date.now() + budgetMs;

  for (const prefix of prefixes) {
    if (Date.now() >= deadline) break;
    const ips = [];
    for (let i = 1; i <= 254; i++) ips.push(prefix + "." + i);

    const found = [];
    for (let i = 0; i < ips.length; i += BATCH) {
      if (Date.now() >= deadline) break;
      const batch = ips.slice(i, i + BATCH);
      const results = await Promise.all(batch.map((ip) => probeMeross(ip, userKey)));
      for (const r of results) {
        if (r) found.push(r);
      }
    }

    // Devices found on this subnet end the search; the remaining subnets
    // are only worth sweeping when this one had nothing.
    if (found.length > 0) return found;
  }
  return [];
}
module.exports = {
  async start(config, api) {
    savedApi = api;
    log = (level, msg) => api.log(level, `[Meross] ${msg}`);

    api.onAction(async (action) => {
      const cfg = api.getConfig() || {};
      if (action === "discover") return { candidates: await discoverMerossCandidates(cfg.userKey) };
      if (action === "testConfig") return testConfig();
      throw new Error(`unknown action: ${action}`);
    });

    let devices = (config.devices || []).filter(Boolean);
    const userKey = config.userKey || "";
    const pollInterval = (config.pollInterval || 10) * 1000;

    if (devices.length === 0) {
      log("info", "No Meross devices configured; scanning the LAN...");
      try {
        // Startup is not bound by the action timeout, so the sweep may take
        // longer than the button-driven one.
        const candidates = await discoverMerossCandidates(userKey, 60000);
        devices = candidates.map((c) => c.value);
        log("info", candidates.length
          ? `Auto-discovered ${candidates.length} Meross device(s)`
          : "No Meross devices found on the LAN");
      } catch (err) {
        log("error", `Discovery failed: ${err.message}`);
      }
    } else {
      log("info", "Meross plugin: " + devices.length + " device(s) configured");
    }

    devices.forEach((raw) => {
      discoverAndRegister(raw, api, userKey).catch(err => log("error", "Failed to discover device: " + err.message));
    });

    pollTimer = setInterval(async () => {
      if (pollInFlight) return;
      pollInFlight = true;
      try {
        await Promise.all([...meta].map(([id, m]) => pollOne(id, m, api)));
      } finally {
        pollInFlight = false;
      }
    }, pollInterval);
    pollTimer.unref();

    api.onCommand((deviceId, key, value) => {
      const m = meta.get(deviceId);
      if (!m) return;

      (async () => {
        try {
          if (key === "on") {
            const namespace = m.deviceType === "outlet"
              ? "Appliance.Control.ToggleX"
              : "Appliance.Control.Toggle";
            const update = { on: !!value };
            if (m.deviceType === "outlet") update.outlet_in_use = !!value;
            await sendCommand(
              api,
              deviceId,
              m,
              namespace,
              { togglex: { onoff: value ? 1 : 0, channel: 0 } },
              update,
            );
          } else if (key === "brightness") {
            await sendCommand(
              api,
              deviceId,
              m,
              "Appliance.Control.Light",
              { light: { onoff: 1, brightness: Math.round(value), channel: 0 } },
              { brightness: value },
            );
          } else if (key === "color_temp") {
            await sendCommand(
              api,
              deviceId,
              m,
              "Appliance.Control.Light",
              { light: { onoff: 1, temperature: Math.round(value), channel: 0 } },
              { color_temp: value },
            );
          } else if (key === "hue" || key === "saturation") {
            const update =
              key === "hue"
                ? { hue: Math.round(value) }
                : { saturation: Math.round(value) };
            await sendCommand(
              api,
              deviceId,
              m,
              "Appliance.Control.Light",
              { light: { onoff: 1, ...update, channel: 0 } },
              update,
            );
          } else if (key === "position") {
            await sendCommand(
              api,
              deviceId,
              m,
              "Appliance.RollerShutter.State",
              { state: { position: Math.round(value) } },
              { position: value },
            );
          } else if (key === "target_temp") {
            await sendCommand(
              api,
              deviceId,
              m,
              "Appliance.Control.Thermostat",
              {
                thermostat: {
                  mode: m.thermostatMode || "heat",
                  targetTemp: Math.round(value * 10),
                },
              },
              { target_temp: value },
            );
          }
        } catch (e) {
          log("error", "Command failed for " + deviceId + ": " + e.message);
        }
      })();
    });
  },

  stop() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    meta.clear();
  },

  setConfig(cfg) {
    this.stop();
    this.start(cfg, savedApi);
  },
};
