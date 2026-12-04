const dns = require('dns').promises;
const net = require('net');
const config = require('../config');
const { AppError } = require('./errors');

function isPrivateIPv4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIPv6(ip) {
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  let m = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (m) return isPrivateIPv4(m[1]);
  m = v.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (m) {
    const hi = parseInt(m[1], 16);
    const lo = parseInt(m[2], 16);
    return isPrivateIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  const first = parseInt(v.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  if (net.isIPv6(ip)) return isPrivateIPv6(ip);
  return true;
}

function parseUpstream(urlStr) {
  let u;
  try { u = new URL(urlStr); } catch { throw new AppError(400, 'invalid_upstream', 'Upstream URL is not a valid URL'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new AppError(400, 'invalid_upstream', 'Upstream URL must use http or https');
  if (u.username || u.password) throw new AppError(400, 'invalid_upstream', 'Upstream URL must not contain credentials');
  if (u.search || u.hash) throw new AppError(400, 'invalid_upstream', 'Upstream URL must not contain a query string or fragment');
  return u;
}

const bare = (host) => host.replace(/^\[|\]$/g, '');

// Cheap, DNS-free check (hostnames + IP literals). Used on every proxied request.
function assertHostLiteral(hostname) {
  if (config.allowPrivateUpstreams) return;
  const h = bare(hostname).toLowerCase();
  if (h === 'localhost' || /\.(localhost|local|internal)$/.test(h)) {
    throw new AppError(400, 'upstream_blocked', 'Upstream host is not allowed');
  }
  if (net.isIP(h) && isPrivateIp(h)) throw new AppError(400, 'upstream_blocked', 'Upstream resolves to a private address');
}

// Full check including DNS resolution. Used when an API is created or updated.
async function validateUpstream(urlStr) {
  const u = parseUpstream(urlStr);
  assertHostLiteral(u.hostname);
  if (!config.allowPrivateUpstreams && !net.isIP(bare(u.hostname))) {
    let addrs;
    try { addrs = await dns.lookup(u.hostname, { all: true }); } catch {
      throw new AppError(400, 'upstream_unresolvable', 'Upstream host could not be resolved');
    }
    if (addrs.some((a) => isPrivateIp(a.address))) {
      throw new AppError(400, 'upstream_blocked', 'Upstream resolves to a private address');
    }
  }
  return u.origin + u.pathname.replace(/\/+$/, '');
}

// Connect-time guard against DNS rebinding: plugged into the undici Agent used by the gateway.
function safeLookup(hostname, opts, cb) {
  const o = typeof opts === 'object' && opts ? opts : {};
  dns.lookup(hostname, o).then(
    (res) => {
      const list = Array.isArray(res) ? res : [res];
      if (!config.allowPrivateUpstreams && list.some((a) => isPrivateIp(a.address))) {
        return cb(new Error('upstream_blocked'));
      }
      if (Array.isArray(res)) return cb(null, res);
      return cb(null, res.address, res.family);
    },
    (err) => cb(err),
  );
}

module.exports = { isPrivateIp, validateUpstream, assertHostLiteral, safeLookup };
