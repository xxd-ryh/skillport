/**
 * SkillPort Host Adapter SDK.
 *
 * A thin HTTP client any AI agent host can embed to execute skills through the
 * SkillPort runtime sidecar. The host stays in charge of the conversation;
 * SkillPort enforces isolation, permissions and audit.
 *
 * Decision protocol (mirrors the sidecar API):
 *   - executed            -> result is in `result`
 *   - confirmation_required -> surface `confirmationId` to the user, then call confirm()
 *   - approval_required   -> route `confirmationId` to an approver, then call approve()
 *   - blocked             -> skill/action violates policy; show `error`
 */
export class SkillPortClient {
  /**
   * @param {object} opts
   * @param {string} opts.sidecarUrl - e.g. http://localhost:7420
   * @param {string} [opts.executor] - identity recorded in audit logs
   * @param {object} [opts.confirmationPolicy]
   * @param {'always'|'never'|'auto'} [opts.confirmationPolicy.mode='auto']
   *     'always' - auto-confirm every medium-risk gate (dangerous: only for dev)
   *     'never'  - never auto-confirm; caller must handle confirmation_required
   *     'auto'   - auto-confirm only when opts.confirmationPolicy.autoConfirm(fn) returns true
   */
  constructor({ sidecarUrl, executor = 'host-sdk', confirmationPolicy = { mode: 'never' } } = {}) {
    this.base = (sidecarUrl || 'http://localhost:7420').replace(/\/$/, '');
    this.executor = executor;
    this.confirmationPolicy = confirmationPolicy;
  }

  async health() {
    return (await fetch(`${this.base}/api/v1/health`)).json();
  }

  async installedSkills() {
    return (await fetch(`${this.base}/api/v1/skills`)).json();
  }

  /**
   * Execute a skill action.
   * @param {string} skillRef - "name@version"
   * @param {string} action - declared action name
   * @param {object} [params]
   * @returns {Promise<object>} decision envelope (see header comment)
   */
  async execute(skillRef, action, params = {}) {
    const res = await fetch(`${this.base}/api/v1/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ skill: skillRef, action, params, executor: this.executor }),
    });
    const body = await res.json();
    if (res.status === 202 && body.status === 'confirmation_required') {
      const mode = this.confirmationPolicy.mode || 'never';
      if (mode === 'always' || (mode === 'auto' && this.confirmationPolicy.autoConfirm?.(body))) {
        return this.confirm(body.confirmationId);
      }
    }
    return body;
  }

  async confirm(confirmationId, { cancel = false } = {}) {
    const res = await fetch(`${this.base}/api/v1/confirm/${confirmationId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(cancel ? { cancel: true } : {}),
    });
    return res.json();
  }

  async approve(approvalId, { approver, reject = false } = {}) {
    const res = await fetch(`${this.base}/api/v1/approve/${approvalId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-skillport-approver': approver },
      body: JSON.stringify(reject ? { reject: true } : {}),
    });
    return res.json();
  }

  async pending() {
    return (await fetch(`${this.base}/api/v1/pending`)).json();
  }

  async policy() {
    return (await fetch(`${this.base}/api/v1/policy`)).json();
  }

  async audit({ format } = {}) {
    const q = format ? `?format=${format}` : '';
    const res = await fetch(`${this.base}/api/v1/audit${q}`);
    return format === 'csv' ? await res.text() : await res.json();
  }
}
