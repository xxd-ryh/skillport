import { loadConfig } from './config.js';

/**
 * Minimal registry HTTP client (Node 18+ global fetch).
 */
export class RegistryClient {
  constructor({ registryUrl, token } = {}) {
    const cfg = loadConfig();
    this.base = (registryUrl || cfg.registryUrl || 'http://localhost:7410').replace(/\/$/, '');
    this.token = token || cfg.token || null;
  }

  async #request(method, pathName, { body, raw, headers = {} } = {}) {
    const h = { ...headers };
    if (this.token) h['authorization'] = `Bearer ${this.token}`;
    if (body !== undefined && !raw) h['content-type'] = 'application/json';
    const res = await fetch(this.base + pathName, {
      method,
      headers: h,
      body: body !== undefined ? (raw ? body : JSON.stringify(body)) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    if (!res.ok) {
      const err = new Error(json?.error || `registry returned ${res.status}`);
      err.code = 'REGISTRY_ERROR';
      err.status = res.status;
      err.body = json;
      throw err;
    }
    return json;
  }

  health() {
    return this.#request('GET', '/api/v1/health');
  }

  /** Upload raw .skill bytes. */
  publish(namespace, name, version, skillBuffer) {
    return this.#request('PUT', `/api/v1/packages/${namespace}/${name}/${version}`, {
      raw: true,
      body: skillBuffer,
      headers: { 'content-type': 'application/octet-stream' },
    });
  }

  metadata(namespace, name) {
    return this.#request('GET', `/api/v1/packages/${namespace}/${name}`);
  }

  /** Download raw .skill bytes (gzip envelope) for integrity verification. */
  async download(namespace, name, version) {
    const headers = {};
    if (this.token) headers['authorization'] = `Bearer ${this.token}`;
    const res = await fetch(`${this.base}/api/v1/packages/${namespace}/${name}/${version}/download`, { headers });
    if (!res.ok) {
      const err = new Error(`registry returned ${res.status} for ${namespace}/${name}@${version}`);
      err.code = 'REGISTRY_ERROR';
      err.status = res.status;
      throw err;
    }
    return Buffer.from(await res.arrayBuffer());
  }

  listNamespaces() {
    return this.#request('GET', '/api/v1/packages');
  }
}
