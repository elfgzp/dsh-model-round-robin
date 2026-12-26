/**
 * dsh-model-round-robin — Client half (Web GUI).
 *
 * Three slots:
 * - `settings.section` — the full settings page (the left-bottom Settings entry).
 * - `conversation.input.model.options` — one root-menu row in the model picker.
 * - `conversation.input.model.pane` — the detail pane that row opens.
 *
 * Rules followed from the shipped Harness plugin guide:
 *
 * 1. No imports of Harness client packages (not even `dsh-client-ui-primitives`).
 *    Every control is hand-written; colours come only from `--dsw-alias-*`
 *    theme tokens, so light and dark both follow the host theme.
 * 2. Nothing else is touched: no shipped slot is replaced, no other plugin's
 *    DOM is read, no component writes outside its own subtree.
 * 3. Session data is read only through the slot's own props and this plugin's
 *    own Host face — never by scanning the session store.
 *
 * Host contract (see `docs/HANDOFF-ui.md`):
 *
 * - Settings (enable switch, default cooldown, subagent switch, priority
 *   routes) live in the Host settings namespace `dsh-model-round-robin` and
 *   are read and written through `ctx.remote.settings`.
 * - Runtime state (cooldowns) is read through the plugin's own Remote
 *   `snapshot()` and changed through `clearCooldown(key)`.
 * - `setRoutes(routes)` is the immediate-apply bypass next to the settings
 *   write; the settings document stays the source of truth.
 * - The model catalog comes from the Host's own `remote.models.catalog()`.
 */

window.__ModuleLoader__.load({
  id: 'dsh-model-round-robin',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Locale namespace owned by this plugin. */
    const NS = 'model-round-robin'

    /** Package name; the Host half's Remote contribution is mounted under it. */
    const PKG = 'dsh-model-round-robin'

    /** Remote namespace the Host half publishes for this plugin. */
    const REMOTE = 'dsh-model-round-robin'

    /** Host service key behind that namespace. */
    const SERVICE = 'ModelRoundRobinService'

    /** Settings namespace on the Host side (the package name). */
    const SETTINGS_NS = 'dsh-model-round-robin'

    /** Key of this plugin's model-menu detail pane. */
    const PANE_KEY = 'model-round-robin'

    /** Id of the root-menu row inside `conversation.input.model.options`. */
    const OPTION_ID = 'model-round-robin'

    /** Default cooldown: five hours (the user's "no recovery time in the error" rule). */
    const DEFAULT_COOLDOWN_MS = 5 * 60 * 60 * 1000

    /** Cooldown lengths offered in the settings page. */
    const COOLDOWN_CHOICES = [
      { ms: 60 * 60 * 1000, key: 'cooldown1h' },
      { ms: 2 * 60 * 60 * 1000, key: 'cooldown2h' },
      { ms: DEFAULT_COOLDOWN_MS, key: 'cooldown5h' },
      { ms: 12 * 60 * 60 * 1000, key: 'cooldown12h' },
      { ms: 24 * 60 * 60 * 1000, key: 'cooldown24h' },
    ]

    /**
     * Copy, one dictionary per shipped locale.
     *
     * The same tables are mirrored in `locale/en.json` and `locale/zh.json`
     * under the `strings` key, so the shipped files carry the bilingual
     * record; the two key sets must stay identical. Those files also carry
     * the `meta` block the Plugin Manager reads without activating the plugin.
     */
    const DICTS = {
      en: {
        // ---- settings navigation label ----
        slotLabel: 'Model round-robin',
        // ---- settings page ----
        pageTitle: 'Model round-robin',
        enableLabel: 'Enable model round-robin',
        enableHint: 'When the model in use fails, the next available model in the priority list takes over automatically.',
        queueTitle: 'Priority list',
        queueHint: 'Top to bottom is the attempt order. P1 is tried first.',
        queueEmpty: 'The list is empty. Add models to start routing.',
        addModel: '+ Add models',
        remove: 'Remove',
        moveUp: 'Move up',
        moveDown: 'Move down',
        dragHandle: 'Drag to reorder',
        healthReady: 'Ready',
        healthCooling: 'Cooling down',
        cooldownRemaining: 'recovers in {duration}',
        cooldownReason: 'Reason: {reason}',
        clearOneCooldown: 'Clear this cooldown',
        cooldownSelect: 'Default cooldown',
        cooldown1h: '1 hour',
        cooldown2h: '2 hours',
        cooldown5h: '5 hours',
        cooldown12h: '12 hours',
        cooldown24h: '24 hours',
        subagentsLabel: 'Also use for subagents',
        subagentsHint: 'Subagents run in the same process and follow the same list.',
        clearCooldowns: 'Clear all cooldowns',
        clearCooldownsDone: 'All cooldowns were cleared.',
        saving: 'Saving…',
        saveFailed: 'Could not save: {error}',
        loadFailed: 'The host did not answer. The values below are the last known ones.',
        hostUnavailable: 'The host connection is not ready yet.',
        loading: 'Loading…',
        // ---- model picker ----
        pickerTitle: 'Add models',
        pickerGroup: 'Provider: {name}',
        pickerNoneSelected: 'Select at least one model.',
        pickerAddN: 'Add {n} to the list',
        pickerAlreadyAdded: '· added',
        catalogEmpty: 'No models are available.',
        catalogLoadFailed: 'Could not load the model catalog: {error}',
        cancel: 'Cancel',
        close: 'Close',
        // ---- durations ----
        durSeconds: '{n} s',
        durMinutes: '{n} min',
        durHours: '{n} h',
        durHoursMinutes: '{h} h {m} min',
        durDays: '{n} d',
        // ---- model menu entry and pane ----
        menuTitle: 'Round-robin settings',
        menuSummary: '{n} models',
        menuSummaryEmpty: 'no models yet',
        menuPaneTitle: 'Model round-robin',
        paneEnabled: 'Enabled',
        paneDisabled: 'Disabled',
        paneEmpty: 'No model is configured yet.',
        paneOpenSettings: 'Open full settings',
        paneNavigateFailed: 'Could not open the settings page.',
        paneCooling: 'Cooling down · {duration}',
      },
      zh: {
        // ---- 设置导航标题 ----
        slotLabel: '模型循环退避',
        // ---- 设置页 ----
        pageTitle: '模型循环退避',
        enableLabel: '启用模型循环退避',
        enableHint: '当前模型失败时，自动按优先级顺序切到下一个可用模型。',
        queueTitle: '优先级列表',
        queueHint: '从上到下即尝试顺序，P1 最优先。',
        queueEmpty: '列表为空，添加模型后开始按优先级路由。',
        addModel: '+ 添加模型',
        remove: '移除',
        moveUp: '上移',
        moveDown: '下移',
        dragHandle: '按住拖动可调整顺序',
        healthReady: '可用',
        healthCooling: '冷却中',
        cooldownRemaining: '{duration} 后恢复',
        cooldownReason: '原因：{reason}',
        clearOneCooldown: '清除这条冷却',
        cooldownSelect: '默认冷却时长',
        cooldown1h: '1 小时',
        cooldown2h: '2 小时',
        cooldown5h: '5 小时',
        cooldown12h: '12 小时',
        cooldown24h: '24 小时',
        subagentsLabel: '同时用于子智能体',
        subagentsHint: '子智能体与主会话在同一进程，沿用同一份列表。',
        clearCooldowns: '清除全部冷却状态',
        clearCooldownsDone: '已清除全部冷却状态。',
        saving: '保存中…',
        saveFailed: '保存失败：{error}',
        loadFailed: '宿主没有响应，下面显示的是最近一次已知状态。',
        hostUnavailable: '宿主连接尚未就绪。',
        loading: '加载中…',
        // ---- 添加模型对话框 ----
        pickerTitle: '添加模型',
        pickerGroup: '厂商：{name}',
        pickerNoneSelected: '请先勾选至少一个模型。',
        pickerAddN: '添加 {n} 个到列表',
        pickerAlreadyAdded: '· 已添加',
        catalogEmpty: '没有可用的模型。',
        catalogLoadFailed: '模型目录加载失败：{error}',
        cancel: '取消',
        close: '关闭',
        // ---- 时长 ----
        durSeconds: '{n} 秒',
        durMinutes: '{n} 分钟',
        durHours: '{n} 小时',
        durHoursMinutes: '{h} 小时 {m} 分钟',
        durDays: '{n} 天',
        // ---- 模型菜单入口与面板 ----
        menuTitle: '循环退避设置',
        menuSummary: '{n} 个模型',
        menuSummaryEmpty: '尚未配置模型',
        menuPaneTitle: '模型循环退避',
        paneEnabled: '已启用',
        paneDisabled: '未启用',
        paneEmpty: '还没有配置任何模型。',
        paneOpenSettings: '打开完整设置',
        paneNavigateFailed: '打不开设置页面。',
        paneCooling: '冷却中 · {duration}',
      },
    }

    /**
     * Put named placeholders into localized copy.
     * @param {string} text - the localized template.
     * @param {Record<string, unknown>} values - placeholder values.
     * @returns {string}
     */
    function fill(text, values) {
      return String(text).replace(/\{(\w+)\}/g, (whole, key) => (
        key in values ? String(values[key]) : whole
      ))
    }

    /**
     * Milliseconds → a localized short duration.
     * @param {number} ms - duration in milliseconds.
     * @param {(key: string, values?: Record<string, unknown>) => string} t - translator.
     * @returns {string}
     */
    function formatDuration(ms, t) {
      const total = Math.max(0, Math.round(Number(ms) / 1000))
      if (total < 60) return t('durSeconds', { n: total })
      const minutes = Math.floor(total / 60)
      if (minutes < 60) return t('durMinutes', { n: minutes })
      const hours = Math.floor(minutes / 60)
      const restMinutes = minutes % 60
      if (hours < 24) {
        return restMinutes === 0
          ? t('durHours', { n: hours })
          : t('durHoursMinutes', { h: hours, m: restMinutes })
      }
      return t('durDays', { n: Math.floor(hours / 24) })
    }

    // ------------------------------------------------------------------
    // Typert Remote contract (the Host half is implemented in index.js).
    //
    // The `parameters` array length must match the Host method signature AND
    // the call site, because the gateway validates the argument count against
    // the declaration. Every method below is called with exactly the number of
    // parameters declared here — including `clearCooldown`, which takes one
    // argument even when that argument is `undefined` ("clear everything").
    // ------------------------------------------------------------------

    /** Minimal strict JSON codec for one remote parameter. */
    const jsonCodec = (symbol) => ({ mode: 'strict', typeSymbol: symbol, create: () => ({}) })

    const TYPERT_REMOTE = {
      package: PKG,
      descriptors: [
        {
          id: `${PKG}#${REMOTE}/snapshot`,
          service: SERVICE,
          namespace: REMOTE,
          method: 'snapshot',
          invocation: { kind: 'direct' },
          // Zero parameters: the snapshot is global, not per session.
          parameters: [],
          result: { mode: 'src-json' },
        },
        {
          id: `${PKG}#${REMOTE}/setRoutes`,
          service: SERVICE,
          namespace: REMOTE,
          method: 'setRoutes',
          invocation: { kind: 'direct' },
          // One parameter: the ordered routes. The call site always passes it.
          parameters: [
            { name: 'routes', wire: 'routes', source: 'json', codec: jsonCodec(`${PKG}#${REMOTE}/setRoutes:routes`) },
          ],
          result: { mode: 'src-json' },
        },
        {
          id: `${PKG}#${REMOTE}/clearCooldown`,
          service: SERVICE,
          namespace: REMOTE,
          method: 'clearCooldown',
          invocation: { kind: 'direct' },
          // One parameter: the cooldown key, or undefined for "clear all".
          // The call site always passes exactly one argument.
          parameters: [
            { name: 'key', wire: 'key', source: 'json', codec: jsonCodec(`${PKG}#${REMOTE}/clearCooldown:key`) },
          ],
          result: { mode: 'src-json' },
        },
        {
          id: `${PKG}#${REMOTE}/modelEfforts`,
          service: SERVICE,
          namespace: REMOTE,
          method: 'modelEfforts',
          invocation: { kind: 'direct' },
          // Two parameters: provider and model, in that order.
          parameters: [
            { name: 'provider', wire: 'provider', source: 'json', codec: jsonCodec(`${PKG}#${REMOTE}/modelEfforts:provider`) },
            { name: 'model', wire: 'model', source: 'json', codec: jsonCodec(`${PKG}#${REMOTE}/modelEfforts:model`) },
          ],
          result: { mode: 'src-json' },
        },
      ],
    }

    /**
     * Unwrap a `{ ok, value }` envelope; a bare value is returned as-is.
     * @param {unknown} raw - the remote answer.
     * @returns {unknown}
     */
    function unwrapEnvelope(raw) {
      if (raw !== null && typeof raw === 'object' && 'ok' in raw) {
        return raw.ok ? (raw.value ?? null) : null
      }
      return raw ?? null
    }

    /**
     * Call one remote method and unwrap its answer.
     * @param {Record<string, Function> | undefined} face - the mounted remote face.
     * @param {string} method - the method name.
     * @param {unknown[]} args - the arguments, matching the declared count.
     * @returns {Promise<unknown>} the unwrapped value, or null on any failure.
     */
    async function callRemote(face, method, args) {
      if (face === undefined || face === null) return null
      const fn = face[method]
      if (typeof fn !== 'function') return null
      try {
        return unwrapEnvelope(await fn(...args))
      } catch (error) {
        console.warn(`[model-round-robin] ${method} failed:`, error)
        return null
      }
    }

    /**
     * The whole Host-facing surface of this plugin, isolated in one place so
     * the UI never talks to the transport directly.
     *
     * The faces arrive late (the Remote mounts asynchronously), so the bridge
     * is mutable: `attach` publishes them and every subscriber re-reads.
     *
     * @returns {object} the host bridge.
     */
    function createHostBridge() {
      /** The mounted `remote.dsh-model-round-robin` face. */
      let face
      /** The context that has `remote` injected; it carries `remote.settings`. */
      let remoteCtx
      /** Subscribers notified when a face arrives. */
      const listeners = new Set()

      /** The `remote.settings` face; provided by the Host's settings service. */
      const settingsRemote = () => {
        try {
          const remote = remoteCtx === undefined ? undefined : remoteCtx.remote
          return remote === undefined ? undefined : remote.settings
        } catch (error) {
          return undefined
        }
      }

      /** The `remote.models` face, read softly: old hosts do not publish it. */
      const modelsRemote = () => {
        try {
          return remoteCtx === undefined
            ? undefined
            : (remoteCtx.get === undefined ? undefined : remoteCtx.get('remote.models'))
        } catch (error) {
          return undefined
        }
      }

      /** Turn a remote answer into a write outcome. */
      const outcome = (value) => {
        if (value === null || value === undefined) return { ok: false, error: 'no-answer' }
        if (value.ok === false) {
          return { ok: false, error: value.reason ?? value.message ?? value.error ?? 'rejected' }
        }
        return { ok: true }
      }

      return {
        /**
         * Publish the mounted remote face.
         * @param {Record<string, Function>} next - the remote face.
         * @param {object} [scope] - the context that has `remote` injected.
         * @returns {void}
         */
        attach(next, scope) {
          face = next
          if (scope !== undefined) remoteCtx = scope
          for (const listener of [...listeners]) {
            try {
              listener()
            } catch (error) {
              console.warn('[model-round-robin] host listener failed:', error)
            }
          }
        },

        /**
         * Observe the arrival of the remote face.
         * @param {() => void} listener - the subscriber.
         * @returns {() => void} the disposer.
         */
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },

        /**
         * Whether the Host half answered at least once.
         * @returns {boolean}
         */
        available() {
          return face !== undefined && face !== null
        },

        /**
         * Read this plugin's settings namespace.
         * @returns {Promise<{value: object, revision: unknown}|null>}
         */
        async readSettings() {
          const remote = settingsRemote()
          if (remote === undefined || typeof remote.describe !== 'function') return null
          try {
            const doc = await remote.describe()
            if (doc === null || typeof doc !== 'object' || doc.ok !== true) return null
            const value = doc.value
            const list = Array.isArray(value) ? value : (value === null || value === undefined ? [] : value.namespaces)
            const namespace = (list ?? []).find((entry) => entry !== null && entry !== undefined && entry.ns === SETTINGS_NS)
            if (namespace === undefined) return { value: {}, revision: undefined }
            return { value: namespace.value ?? {}, revision: namespace.revision }
          } catch (error) {
            console.warn('[model-round-robin] settings.describe failed:', error)
            return null
          }
        },

        /**
         * Write one settings patch into this plugin's namespace.
         * @param {object} patch - the fields to change.
         * @returns {Promise<{ok: boolean, error?: string}>}
         */
        async updateSettings(patch) {
          const remote = settingsRemote()
          if (remote === undefined || typeof remote.update !== 'function') {
            return { ok: false, error: 'settings-unavailable' }
          }
          try {
            const current = await this.readSettings()
            const result = await remote.update(SETTINGS_NS, patch, current === null ? undefined : current.revision)
            if (result !== null && typeof result === 'object' && result.ok === false) {
              return { ok: false, error: result.reason ?? result.message ?? result.error ?? 'rejected' }
            }
            return { ok: true }
          } catch (error) {
            console.warn('[model-round-robin] settings.update failed:', error)
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
          }
        },

        /**
         * Read the runtime state: routes, cooldowns and the effective defaults.
         * @returns {Promise<object|null>}
         */
        async snapshot() {
          const value = await callRemote(face, 'snapshot', [])
          if (value === null || typeof value !== 'object') return null
          return value
        },

        /**
         * Apply a route order immediately, next to the settings write.
         * @param {Array<{provider: string, model: string}>} routes - the ordered routes.
         * @returns {Promise<{ok: boolean, error?: string}>}
         */
        async setRoutes(routes) {
          return outcome(await callRemote(face, 'setRoutes', [routes]))
        },

        /**
         * Clear one cooldown, or every cooldown.
         * @param {string|undefined} key - the cooldown key, or undefined for all.
         * @returns {Promise<{ok: boolean, error?: string}>}
         */
        async clearCooldown(key) {
          // Always exactly one argument: the gateway checks the count.
          return outcome(await callRemote(face, 'clearCooldown', [key]))
        },

        /**
         * Read the reasoning levels one model publishes.
         * @param {string} provider - the provider id.
         * @param {string} model - the model id.
         * @returns {Promise<object|null>}
         */
        async modelEfforts(provider, model) {
          return callRemote(face, 'modelEfforts', [provider, model])
        },

        /**
         * Read the provider-grouped model catalog.
         * @returns {Promise<Array<{id: string, name: string, models: Array<{id: string, name: string}>}>|null>}
         */
        async listCatalog() {
          const remote = modelsRemote()
          if (remote !== undefined && remote !== null && typeof remote.catalog === 'function') {
            try {
              const answer = await remote.catalog()
              const value = unwrapEnvelope(answer)
              if (value !== null && typeof value === 'object' && Array.isArray(value.groups)) {
                return value.groups
              }
            } catch (error) {
              console.warn('[model-round-robin] models.catalog failed:', error)
            }
          }
          return null
        },
      }
    }

    // ------------------------------------------------------------------
    // Styles: one stylesheet, installed once, removed with the plugin.
    // ------------------------------------------------------------------

    const CSS = `
.mrr-page{display:flex;flex-direction:column;gap:16px;max-width:720px;padding:16px 20px;color:var(--dsw-alias-label-primary,inherit);font-size:13px;line-height:1.45;}
.mrr-banner{padding:8px 10px;border-radius:8px;font-size:12px;color:var(--dsw-alias-state-error-primary,#c94141);border:0.5px solid var(--dsw-alias-state-error-primary,#c9414144);background:var(--dsw-alias-bg-layer-1,transparent);}
.mrr-note{padding:8px 10px;border-radius:8px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit);border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));background:var(--dsw-alias-bg-layer-1,transparent);}
.mrr-title{font-weight:600;font-size:13px;}
.mrr-fieldHint{color:var(--dsw-alias-label-secondary,inherit);font-size:12px;line-height:1.45;margin-top:2px;}
.mrr-section{display:flex;flex-direction:column;gap:8px;}
.mrr-sectionHead{display:flex;align-items:center;justify-content:space-between;gap:8px;}
.mrr-sectionTitle{font-weight:600;}
.mrr-list{display:flex;flex-direction:column;gap:6px;}
.mrr-row{display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));background:var(--dsw-alias-bg-layer-1,transparent);}
.mrr-row[data-drop="true"]{border-color:var(--dsw-alias-brand-primary,#4d6bfe);border-style:dashed;}
.mrr-row[data-dragging="true"]{opacity:.5;}
.mrr-handle{flex:none;cursor:grab;opacity:.5;font-size:13px;line-height:1;user-select:none;-webkit-user-select:none;}
.mrr-priority{flex:none;width:24px;font-weight:600;font-size:12px;}
.mrr-name{flex:1 1 auto;min-width:0;display:flex;align-items:baseline;gap:6px;}
.mrr-model{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mrr-provider{flex:0 1 auto;min-width:0;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:var(--dsw-alias-label-secondary,inherit);}
.mrr-badge{flex:none;font-size:11px;line-height:16px;padding:1px 6px;border-radius:6px;border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap;}
.mrr-badge[data-state="ready"]{color:var(--dsw-alias-state-success-primary,#2f9e44);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2f9e44) 45%,transparent);}
.mrr-badge[data-state="cooling"]{color:var(--dsw-alias-state-warn-primary,#b07d1a);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b07d1a) 45%,transparent);}
.mrr-btn{flex:none;height:26px;padding:0 10px;border-radius:6px;font:inherit;font-size:12px;cursor:pointer;border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));background:transparent;color:var(--dsw-alias-label-primary,inherit);}
.mrr-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.1));}
.mrr-btn:disabled{cursor:not-allowed;opacity:.4;}
.mrr-btnPrimary{border-color:transparent;background:var(--dsw-alias-brand-primary,#4d6bfe);color:var(--dsw-alias-label-primary-foreground,#fff);}
.mrr-iconBtn{flex:none;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;padding:0;border-radius:6px;font:inherit;font-size:12px;cursor:pointer;border:0.5px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,inherit);}
.mrr-iconBtn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.1));}
.mrr-iconBtn:disabled{cursor:not-allowed;opacity:.3;}
.mrr-select{height:26px;padding:0 8px;border-radius:6px;font:inherit;font-size:12px;border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);}
.mrr-field{display:flex;align-items:center;justify-content:space-between;gap:12px;}
.mrr-fieldLabel{flex:1;min-width:0;}
.mrr-fieldTitle{font-weight:500;}
.mrr-switch{flex:none;position:relative;width:34px;height:20px;border-radius:10px;border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.12));cursor:pointer;padding:0;transition:background .15s ease;}
.mrr-switch[data-on="true"]{background:var(--dsw-alias-brand-primary,#4d6bfe);border-color:transparent;}
.mrr-switchKnob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-primary,#fff);transition:transform .15s ease;}
.mrr-switch[data-on="true"] .mrr-switchKnob{transform:translateX(14px);}
.mrr-switch:disabled{cursor:not-allowed;opacity:.45;}
.mrr-overlay{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.35);}

.mrr-dialog{width:460px;max-width:calc(100vw - 32px);max-height:70vh;display:flex;flex-direction:column;border-radius:12px;background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-base,#fff));border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.4));box-shadow:0 8px 32px rgba(0,0,0,.18);color:var(--dsw-alias-label-primary,inherit);}
.mrr-dialogHead{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 16px;font-weight:600;font-size:13px;border-bottom:0.5px solid var(--dsw-alias-border-l1,rgba(128,128,128,.25));}
.mrr-dialogBody{overflow-y:auto;overflow-x:hidden;padding:6px 8px;}
.mrr-dialogFoot{display:flex;align-items:center;gap:8px;padding:10px 14px;border-top:0.5px solid var(--dsw-alias-border-l1,rgba(128,128,128,.25));}
/* Mobile: the model picker is opened from the composer's model menu, so on
   touch screens it docks as a bottom sheet with touch-sized controls and
   safe-area padding rather than a floating centred dialog. */
@media (max-width: 767px) and (pointer: coarse) {
  .mrr-overlay{align-items:flex-end;justify-content:stretch;}
  .mrr-dialog{width:100%;max-width:100%;max-height:calc(var(--dsha-mobile-visible-vh, 100dvh) - 48px);border-radius:16px 16px 0 0;padding-bottom:env(safe-area-inset-bottom,0px);}
  .mrr-dialogHead{padding:14px 16px;font-size:15px;}
  .mrr-dialogFoot{padding:10px 16px calc(12px + env(safe-area-inset-bottom,0px));}
  .mrr-btn{min-height:44px;}
  .mrr-modelRow,.mrr-groupHead{min-height:44px;}
.mrr-groupHead{width:100%;text-align:left;padding:8px 10px;box-sizing:border-box;background:transparent;border:none;color:inherit;cursor:pointer;font:inherit;font-size:12px;font-weight:600;display:flex;justify-content:space-between;align-items:center;border-radius:8px;}
.mrr-groupHead:hover{background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.1));}
.mrr-modelRow{display:flex;align-items:center;gap:8px;box-sizing:border-box;width:100%;padding:7px 14px;font-size:13px;border-radius:6px;}
.mrr-modelRow:hover{background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.1));}
.mrr-modelLabel{flex:1;min-width:0;display:flex;align-items:center;gap:8px;cursor:pointer;}
.mrr-modelName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mrr-check{flex:none;appearance:none;-webkit-appearance:none;width:16px;height:16px;margin:0;border-radius:5px;border:1.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.4));background:var(--dsw-alias-bg-layer-1,transparent);cursor:pointer;position:relative;}
.mrr-check:checked{background:var(--dsw-alias-brand-primary,#4d6bfe);border-color:var(--dsw-alias-brand-primary,#4d6bfe);}
.mrr-check:checked::after{content:'';position:absolute;left:4.5px;top:1.5px;width:4px;height:8px;border:2px solid var(--dsw-alias-label-primary-foreground,#fff);border-width:0 2px 2px 0;transform:rotate(45deg);}
.mrr-check:disabled{opacity:.35;cursor:not-allowed;}
.mrr-menuRow{display:flex;align-items:center;gap:8px;width:100%;padding:6px 10px;background:transparent;border:none;color:inherit;font:inherit;font-size:12px;text-align:left;cursor:pointer;border-radius:6px;}
.mrr-menuRow:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.1));}
.mrr-menuRow:disabled{cursor:not-allowed;opacity:.45;}
.mrr-menuLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mrr-menuValue{flex:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,inherit);}
.mrr-menuChevron{flex:none;color:var(--dsw-alias-label-tertiary,inherit);font-size:10px;}
.mrr-pane{display:flex;flex-direction:column;gap:8px;font-size:12px;color:var(--dsw-alias-label-primary,inherit);}
.mrr-paneList{display:flex;flex-direction:column;gap:4px;max-height:220px;overflow:auto;}
.mrr-paneRow{display:flex;align-items:center;gap:6px;}
.mrr-panePriority{flex:none;width:20px;font-weight:600;color:var(--dsw-alias-label-secondary,inherit);}
.mrr-paneName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mrr-paneNote{color:var(--dsw-alias-label-secondary,inherit);}
.mrr-paneError{color:var(--dsw-alias-state-error-primary,#c94141);}
`

    /**
     * Install the stylesheet once per page, keyed by id so a re-mount
     * refreshes the text instead of stacking duplicates.
     * @returns {void}
     */
    function ensureCss() {
      if (typeof document === 'undefined') return
      const id = 'dsh-model-round-robin-style'
      const existing = document.getElementById(id)
      if (existing !== null) {
        if (existing.textContent !== CSS) existing.textContent = CSS
        return
      }
      const style = document.createElement('style')
      style.id = id
      style.dataset.plugin = PKG
      style.textContent = CSS
      document.head.appendChild(style)
    }

    // ------------------------------------------------------------------
    // Shared small controls (hand-written; no Harness primitive is imported).
    // ------------------------------------------------------------------

    /**
     * A two-state switch with the `switch` role and `aria-checked`.
     * @param {object} props - `checked`, `onChange`, `label`, `disabled`.
     * @returns {Function} the element.
     */
    function Switch(props) {
      const { checked, onChange, label, disabled } = props
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'aria-label': label,
        className: 'mrr-switch',
        'data-on': checked ? 'true' : 'false',
        disabled: disabled === true,
        onClick: () => { if (disabled !== true) onChange(!checked) },
      }, h('span', { className: 'mrr-switchKnob', 'aria-hidden': 'true' }))
    }

    /**
     * A small square icon button.
     * @param {object} props - `label`, `onClick`, `disabled`, `children`.
     * @returns {Function} the element.
     */
    function IconButton(props) {
      const { label, onClick, disabled, children } = props
      return h('button', {
        type: 'button',
        className: 'mrr-iconBtn',
        title: label,
        'aria-label': label,
        disabled: disabled === true,
        onClick,
      }, children)
    }

    // ------------------------------------------------------------------
    // Data shapes shared by the page and the pane.
    // ------------------------------------------------------------------

    /**
     * Normalize a route list into `{provider, model}` rows, keeping the order.
     * @param {unknown} raw - the raw routes value.
     * @returns {Array<{provider: string, model: string}>}
     */
    function normalizeRoutes(raw) {
      if (!Array.isArray(raw)) return []
      const rows = []
      for (const entry of raw) {
        if (entry === null || typeof entry !== 'object') continue
        const provider = typeof entry.provider === 'string' ? entry.provider : ''
        const model = typeof entry.model === 'string' ? entry.model : ''
        if (provider === '' || model === '') continue
        rows.push({ provider, model })
      }
      return rows
    }

    /**
     * Normalize the cooldown records the Host returned.
     *
     * The Host reports one record per model:
     * `{ key, provider, model, cooldownUntil, remainingMs, failures, code,
     *    message, cooling }`.
     *
     * @param {unknown} raw - the raw cooldown value.
     * @returns {Array<{key: string, provider: string, model: string, until: number, cooling: boolean, code: string, message: string}>}
     */
    function normalizeCooldowns(raw) {
      if (!Array.isArray(raw)) return []
      const rows = []
      for (const entry of raw) {
        if (entry === null || typeof entry !== 'object') continue
        const provider = typeof entry.provider === 'string' ? entry.provider : ''
        const model = typeof entry.model === 'string' ? entry.model : ''
        const key = typeof entry.key === 'string' && entry.key !== '' ? entry.key : `${provider}/${model}`
        if (provider === '' || model === '') continue
        const until = Number(entry.cooldownUntil)
        rows.push({
          key,
          provider,
          model,
          until: Number.isFinite(until) ? until : 0,
          cooling: entry.cooling === true,
          code: typeof entry.code === 'string' ? entry.code : '',
          message: typeof entry.message === 'string' ? entry.message : '',
        })
      }
      return rows
    }

    /**
     * Find the cooldown record of one route.
     * @param {Array<object>} cooldowns - the records.
     * @param {{provider: string, model: string}} row - the route.
     * @returns {object|null}
     */
    function cooldownOf(cooldowns, row) {
      for (const entry of cooldowns) {
        if (entry.provider === row.provider && entry.model === row.model) return entry
      }
      return null
    }

    // ------------------------------------------------------------------
    // Settings page.
    // ------------------------------------------------------------------

    /**
     * The model picker: provider-grouped checkboxes, batch submission.
     *
     * @param {object} props - `t`, `host`, `existing` (routes), `onClose`, `onConfirm`.
     * @returns {Function} the element.
     */
    function ModelPicker(props) {
      const { t, host, existing, onClose, onConfirm } = props

      const [groups, setGroups] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [openGroup, setOpenGroup] = React.useState(null)
      // The checked set is keyed by `<provider>/<model>`; the whole set is
      // submitted at once, so several models can be queued in one action.
      const [checked, setChecked] = React.useState({})
      const [submitError, setSubmitError] = React.useState(null)
      const rootRef = React.useRef(null)

      React.useEffect(() => {
        let alive = true
        void (async () => {
          try {
            const catalog = await host.listCatalog()
            if (!alive) return
            if (catalog === null) throw new Error(t('catalogEmpty'))
            setGroups(catalog)
          } catch (caught) {
            if (alive) setError(t('catalogLoadFailed', { error: caught instanceof Error ? caught.message : String(caught) }))
          }
        })()
        return () => { alive = false }
      }, [host, t])

      // Close on Escape or on a press outside the dialog.
      React.useEffect(() => {
        const onDown = (event) => {
          const root = rootRef.current
          if (root !== null && typeof root.contains === 'function' && root.contains(event.target)) return
          onClose()
        }
        const onKey = (event) => { if (event.key === 'Escape') onClose() }
        document.addEventListener('mousedown', onDown, true)
        document.addEventListener('keydown', onKey, true)
        return () => {
          document.removeEventListener('mousedown', onDown, true)
          document.removeEventListener('keydown', onKey, true)
        }
      }, [onClose])

      /** Toggle one model row in the checked set. */
      const toggle = (provider, model) => {
        const key = `${provider}/${model}`
        setChecked((previous) => {
          const next = { ...previous }
          if (next[key]) delete next[key]
          else next[key] = true
          return next
        })
      }

      /**
       * Collect the checked rows and hand them to the page in one batch.
       *
       * The rows are expanded provider by provider, in catalog order, so the
       * queue the user receives keeps a predictable order. Models already in
       * the queue are never included.
       */
      const confirmSelection = () => {
        const selected = []
        for (const group of groups ?? []) {
          for (const model of group.models ?? []) {
            if (model === null || typeof model !== 'object') continue
            const key = `${group.id}/${model.id}`
            if (checked[key] !== true) continue
            if (existing.some((row) => row.provider === group.id && row.model === model.id)) continue
            selected.push({ provider: group.id, model: model.id })
          }
        }
        if (selected.length === 0) {
          setSubmitError(t('pickerNoneSelected'))
          return
        }
        onConfirm(selected)
      }

      const selectedCount = Object.keys(checked).length
      const existingKeys = new Set(existing.map((row) => `${row.provider}/${row.model}`))

      const body = []
      if (error !== null) {
        body.push(h('div', { key: 'error', className: 'mrr-note' }, error))
      } else if (groups === null) {
        body.push(h('div', { key: 'loading', className: 'mrr-note' }, t('loading')))
      } else if (groups.length === 0) {
        body.push(h('div', { key: 'empty', className: 'mrr-note' }, t('catalogEmpty')))
      } else {
        for (const group of groups) {
          const expanded = openGroup === group.id
          const groupRows = []
          for (const model of group.models ?? []) {
            if (model === null || typeof model !== 'object') continue
            const key = `${group.id}/${model.id}`
            const inQueue = existingKeys.has(key)
            const isChecked = !inQueue && checked[key] === true
            groupRows.push(h('div', { key: model.id, className: 'mrr-modelRow' },
              h('label', { className: 'mrr-modelLabel' },
                h('input', {
                  type: 'checkbox',
                  className: 'mrr-check',
                  checked: isChecked,
                  disabled: inQueue,
                  onChange: () => { if (!inQueue) toggle(group.id, model.id) },
                  'aria-label': model.name || model.id,
                }),
                h('span', { className: 'mrr-modelName' },
                  `${model.name || model.id}${inQueue ? ` ${t('pickerAlreadyAdded')}` : ''}`),
              ),
            ))
          }
          body.push(h('div', { key: group.id },
            h('button', {
              type: 'button',
              className: 'mrr-groupHead',
              'aria-expanded': expanded ? 'true' : 'false',
              onClick: () => { setOpenGroup(expanded ? null : group.id) },
            },
              h('span', null, t('pickerGroup', { name: group.name || group.id })),
              h('span', { 'aria-hidden': 'true' }, expanded ? '▾' : '▸'),
            ),
            expanded ? h('div', { key: 'models' }, groupRows) : null,
          ))
        }
      }

      return h('div', { className: 'mrr-overlay', role: 'presentation' },
        h('div', {
          ref: rootRef,
          className: 'mrr-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('pickerTitle'),
        },
          h('div', { className: 'mrr-dialogHead' },
            h('span', null, t('pickerTitle')),
            h('button', { type: 'button', className: 'mrr-btn', onClick: onClose }, t('close')),
          ),
          h('div', { className: 'mrr-dialogBody' }, body),
          submitError !== null
            ? h('div', { key: 'submitError', className: 'mrr-note', style: { margin: '0 14px 8px' } }, submitError)
            : null,
          h('div', { className: 'mrr-dialogFoot' },
            h('button', {
              type: 'button',
              className: 'mrr-btn mrr-btnPrimary',
              style: { flex: '1' },
              disabled: selectedCount === 0,
              onClick: confirmSelection,
            }, selectedCount === 0 ? t('close') : t('pickerAddN', { n: selectedCount })),
            h('button', { type: 'button', className: 'mrr-btn', onClick: onClose }, t('cancel')),
          ),
        ),
      )
    }

    /**
     * The settings page itself.
     *
     * @param {object} props - `t`, `host`.
     * @returns {Function} the element.
     */
    function SettingsPage(props) {
      const { t, host } = props

      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [pickerOpen, setPickerOpen] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      // Drag state: `dragFrom` is the dragged row, `dragOver` the hovered one.
      const [dragFrom, setDragFrom] = React.useState(null)
      const [dragOver, setDragOver] = React.useState(null)
      // A tick that re-renders the page so cooldown countdowns stay true.
      const [, setTick] = React.useState(0)

      /**
       * Read the Host state and fold it into the page's view model.
       *
       * The settings namespace carries the switch, the default cooldown, the
       * subagent flag and the routes; the Remote snapshot carries the
       * cooldowns and the effective defaults.
       *
       * @returns {Promise<void>}
       */
      const refresh = React.useCallback(async () => {
        const [settings, snapshot] = await Promise.all([
          host.readSettings(),
          host.snapshot(),
        ])
        if (settings === null && snapshot === null) {
          setState(null)
          return
        }
        const values = settings === null ? {} : settings.value
        const defaults = snapshot !== null && snapshot.defaults !== null && typeof snapshot.defaults === 'object'
          ? snapshot.defaults
          : {}
        const routes = values.routes !== undefined ? values.routes : (snapshot === null ? undefined : snapshot.routes)
        setState({
          enabled: values.enabled === true,
          includeSubagents: values.includeSubagents !== undefined
            ? values.includeSubagents !== false
            : defaults.includeSubagents !== false,
          defaultCooldownMs: Number.isFinite(Number(values.defaultCooldownMs))
            ? Number(values.defaultCooldownMs)
            : (Number.isFinite(Number(defaults.defaultCooldownMs))
                ? Number(defaults.defaultCooldownMs)
                : DEFAULT_COOLDOWN_MS),
          routes: normalizeRoutes(routes),
          cooldowns: normalizeCooldowns(snapshot === null ? undefined : snapshot.models),
        })
      }, [host])

      React.useEffect(() => { void refresh() }, [refresh])

      // Re-read when the Host half finishes mounting.
      React.useEffect(() => host.subscribe(() => { void refresh() }), [host, refresh])

      // The countdown ticks on its own so the remaining time stays true.
      React.useEffect(() => {
        const timer = setInterval(() => { setTick((value) => value + 1) }, 1000)
        return () => clearInterval(timer)
      }, [])

      /**
       * Write one settings field.
       * @param {object} patch - the fields to change.
       * @returns {Promise<void>}
       */
      const writeSettings = async (patch) => {
        setBusy(true)
        const result = await host.updateSettings(patch)
        await refresh()
        setError(result.ok ? null : t('saveFailed', { error: result.error }))
        setBusy(false)
      }

      /**
       * Write the priority list.
       *
       * The settings document stays the source of truth; `setRoutes` is the
       * immediate-apply bypass next to it, so a new order takes effect
       * without waiting for the next request.
       *
       * @param {Array<{provider: string, model: string}>} routes - the ordered list.
       * @returns {Promise<void>}
       */
      const writeRoutes = async (routes) => {
        setBusy(true)
        const result = await host.updateSettings({ routes })
        if (!result.ok) {
          setError(t('saveFailed', { error: result.error }))
          await refresh()
          setBusy(false)
          return
        }
        await host.setRoutes(routes)
        await refresh()
        setError(null)
        setBusy(false)
      }

      /**
       * Move the row at `from` to the position `to` (drag-and-drop reorder).
       * @param {number} from - the source index.
       * @param {number} to - the target index.
       * @returns {Promise<void>}
       */
      const reorderRoutes = async (from, to) => {
        if (state === null) return
        if (from === to) return
        if (from < 0 || to < 0 || from >= state.routes.length || to >= state.routes.length) return
        const routes = [...state.routes]
        const [moved] = routes.splice(from, 1)
        routes.splice(to, 0, moved)
        await writeRoutes(routes)
      }

      /**
       * Move one row up by one position.
       * @param {number} index - the row index.
       * @returns {Promise<void>}
       */
      const moveRouteUp = async (index) => {
        if (state === null) return
        if (index <= 0) return
        await reorderRoutes(index, index - 1)
      }

      /**
       * Move one row down by one position.
       * @param {number} index - the row index.
       * @returns {Promise<void>}
       */
      const moveRouteDown = async (index) => {
        if (state === null) return
        if (index >= state.routes.length - 1) return
        await reorderRoutes(index, index + 1)
      }

      /**
       * Remove one row from the list.
       * @param {number} index - the row index.
       * @returns {Promise<void>}
       */
      const removeRoute = async (index) => {
        if (state === null) return
        await writeRoutes(state.routes.filter((_, position) => position !== index))
      }

      /**
       * Append the models the picker returned, keeping the existing order and
       * refusing duplicates.
       * @param {Array<{provider: string, model: string}>} entries - picked rows.
       * @returns {Promise<void>}
       */
      const enqueueModels = async (entries) => {
        if (state === null) return
        const routes = [...state.routes]
        for (const entry of entries) {
          const known = routes.some((row) => row.provider === entry.provider && row.model === entry.model)
          if (known) continue
          routes.push({ provider: entry.provider, model: entry.model })
        }
        setPickerOpen(false)
        await writeRoutes(routes)
      }

      /**
       * Drop every cooldown record on the Host.
       * @returns {Promise<void>}
       */
      const clearAllCooldowns = async () => {
        setBusy(true)
        // One argument, even though it means "clear everything".
        const result = await host.clearCooldown(undefined)
        await refresh()
        setError(result.ok ? null : t('saveFailed', { error: result.error }))
        setNotice(result.ok ? t('clearCooldownsDone') : null)
        setBusy(false)
      }

      /**
       * Drop one model's cooldown.
       * @param {string} key - the cooldown key, `provider/model`.
       * @returns {Promise<void>}
       */
      const clearOneCooldown = async (key) => {
        setBusy(true)
        const result = await host.clearCooldown(key)
        await refresh()
        setError(result.ok ? null : t('saveFailed', { error: result.error }))
        setBusy(false)
      }

      if (state === null) {
        return h('div', { className: 'mrr-page' },
          h('div', { className: 'mrr-banner' }, host.available() ? t('loadFailed') : t('hostUnavailable')),
          h('div', { className: 'mrr-note' }, t('loading')),
        )
      }

      const now = Date.now()
      const rows = []
      for (let index = 0; index < state.routes.length; index += 1) {
        const row = state.routes[index]
        const cooldown = cooldownOf(state.cooldowns, row)
        const cooling = cooldown !== null && (cooldown.cooling === true || cooldown.until > now)
        const badge = cooling
          ? t('cooldownRemaining', { duration: formatDuration(Math.max(0, cooldown.until - now), t) })
          : t('healthReady')
        const reason = cooldown === null ? '' : (cooldown.message !== '' ? cooldown.message : cooldown.code)
        const title = cooling
          ? `${badge} · ${t('cooldownReason', { reason: reason !== '' ? reason : t('healthCooling') })}`
          : badge
        rows.push(h('div', {
          key: `${row.provider}/${row.model}`,
          className: 'mrr-row',
          draggable: true,
          'data-drop': dragOver === index && dragFrom !== null && dragFrom !== index ? 'true' : 'false',
          'data-dragging': dragFrom === index ? 'true' : 'false',
          onDragStart: (event) => {
            setDragFrom(index)
            try {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', `${row.provider}/${row.model}`)
            } catch (error) { /* older browsers ignore the payload */ }
          },
          onDragOver: (event) => {
            event.preventDefault()
            try { event.dataTransfer.dropEffect = 'move' } catch (error) { /* noop */ }
            if (dragOver !== index) setDragOver(index)
          },
          onDrop: (event) => {
            event.preventDefault()
            const from = dragFrom
            setDragFrom(null)
            setDragOver(null)
            if (from !== null && from !== index) void reorderRoutes(from, index)
          },
          onDragEnd: () => { setDragFrom(null); setDragOver(null) },
        },
          h('span', { className: 'mrr-handle', title: t('dragHandle'), 'aria-label': t('dragHandle') }, '⠿'),
          h('span', { className: 'mrr-priority' }, `P${index + 1}`),
          h('span', { className: 'mrr-name' },
            h('span', { className: 'mrr-model', title: `${row.provider} / ${row.model}` }, row.model),
            h('span', { className: 'mrr-provider', title: row.provider }, row.provider),
          ),
          h('span', {
            className: 'mrr-badge',
            'data-state': cooling ? 'cooling' : 'ready',
            title,
          }, badge),
          cooling && cooldown !== null
            ? IconButton({
                label: t('clearOneCooldown'),
                disabled: busy,
                onClick: () => { void clearOneCooldown(cooldown.key) },
                children: '↺',
              })
            : null,
          IconButton({
            label: t('moveUp'),
            disabled: index === 0 || busy,
            onClick: () => { void moveRouteUp(index) },
            children: '↑',
          }),
          IconButton({
            label: t('moveDown'),
            disabled: index === state.routes.length - 1 || busy,
            onClick: () => { void moveRouteDown(index) },
            children: '↓',
          }),
          IconButton({
            label: t('remove'),
            disabled: busy,
            onClick: () => { void removeRoute(index) },
            children: '✕',
          }),
        ))
      }

      const children = []
      children.push(h('div', { key: 'title', className: 'mrr-title' }, t('pageTitle')))
      if (error !== null) {
        children.push(h('div', { key: 'error', className: 'mrr-banner', role: 'alert' }, error))
      }
      if (notice !== null) {
        children.push(h('div', { key: 'notice', className: 'mrr-note' }, notice))
      }
      children.push(h('div', { key: 'enable', className: 'mrr-field' },
        h('div', { className: 'mrr-fieldLabel' },
          h('div', { className: 'mrr-fieldTitle' }, t('enableLabel')),
          h('div', { className: 'mrr-fieldHint' }, t('enableHint')),
        ),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          busy ? h('span', { className: 'mrr-fieldHint' }, t('saving')) : null,
          Switch({
            checked: state.enabled,
            disabled: busy,
            label: t('enableLabel'),
            onChange: (value) => { void writeSettings({ enabled: value }) },
          }),
        ),
      ))
      children.push(h('div', { key: 'queue', className: 'mrr-section' },
        h('div', { className: 'mrr-sectionHead' },
          h('div', null,
            h('div', { className: 'mrr-sectionTitle' }, t('queueTitle')),
            h('div', { className: 'mrr-fieldHint' }, t('queueHint')),
          ),
          h('button', {
            type: 'button',
            className: 'mrr-btn',
            disabled: busy,
            onClick: () => { setPickerOpen(true) },
          }, t('addModel')),
        ),
        rows.length === 0
          ? h('div', { className: 'mrr-note' }, t('queueEmpty'))
          : h('div', { className: 'mrr-list' }, rows),
      ))
      children.push(h('div', { key: 'cooldown', className: 'mrr-field' },
        h('div', { className: 'mrr-fieldLabel' },
          h('div', { className: 'mrr-fieldTitle' }, t('cooldownSelect')),
        ),
        h('select', {
          className: 'mrr-select',
          value: String(state.defaultCooldownMs),
          disabled: busy,
          onChange: (event) => { void writeSettings({ defaultCooldownMs: Number(event.target.value) }) },
        }, COOLDOWN_CHOICES.map((choice) => h('option', {
          key: choice.ms,
          value: String(choice.ms),
        }, t(choice.key)))),
      ))
      children.push(h('div', { key: 'subagents', className: 'mrr-field' },
        h('div', { className: 'mrr-fieldLabel' },
          h('div', { className: 'mrr-fieldTitle' }, t('subagentsLabel')),
          h('div', { className: 'mrr-fieldHint' }, t('subagentsHint')),
        ),
        Switch({
          checked: state.includeSubagents,
          disabled: busy,
          label: t('subagentsLabel'),
          onChange: (value) => { void writeSettings({ includeSubagents: value }) },
        }),
      ))
      children.push(h('div', { key: 'actions' },
        h('button', {
          type: 'button',
          className: 'mrr-btn',
          disabled: busy,
          onClick: () => { void clearAllCooldowns() },
        }, t('clearCooldowns')),
      ))

      return h('div', { className: 'mrr-page' },
        children,
        pickerOpen
          ? h(ModelPicker, {
              key: 'picker',
              t,
              host,
              existing: state.routes,
              onClose: () => { setPickerOpen(false) },
              onConfirm: (entries) => { void enqueueModels(entries) },
            })
          : null,
      )
    }

    // ------------------------------------------------------------------
    // Model-menu entry and its detail pane.
    // ------------------------------------------------------------------

    /**
     * The root-menu row inside the model picker.
     *
     * @param {object} props - the slot's props, including `openPane` and `locked`.
     * @returns {Function} the element.
     */
    function ModelMenuOption(props) {
      const { t, locked, openPane, host } = props
      const [count, setCount] = React.useState(null)

      React.useEffect(() => {
        let alive = true
        const read = () => {
          void (async () => {
            const [settings, snapshot] = await Promise.all([host.readSettings(), host.snapshot()])
            if (!alive) return
            const values = settings === null ? {} : settings.value
            const routes = values.routes !== undefined ? values.routes : (snapshot === null ? undefined : snapshot.routes)
            setCount(normalizeRoutes(routes).length)
          })()
        }
        read()
        const off = host.subscribe(read)
        return () => { alive = false; off() }
      }, [host])

      return h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'mrr-menuRow',
        'data-model-menu-pane': PANE_KEY,
        disabled: locked === true,
        onClick: () => { openPane({ key: PANE_KEY, title: t('menuPaneTitle') }) },
      },
        h('span', { className: 'mrr-menuLabel' }, t('menuTitle')),
        h('span', { className: 'mrr-menuValue' },
          count === null || count === 0 ? t('menuSummaryEmpty') : t('menuSummary', { n: count })),
        h('span', { className: 'mrr-menuChevron', 'aria-hidden': 'true' }, '›'),
      )
    }

    /**
     * The detail pane the row above opens.
     *
     * @param {object} props - the slot's props, including `dismiss` and `reportFailure`.
     * @returns {Function} the element.
     */
    function ModelMenuPane(props) {
      const { t, dismiss, reportFailure, host, navigation } = props
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState(null)

      React.useEffect(() => {
        let alive = true
        const read = () => {
          void (async () => {
            const [settings, snapshot] = await Promise.all([host.readSettings(), host.snapshot()])
            if (!alive) return
            if (settings === null && snapshot === null) {
              setError(t('loadFailed'))
              return
            }
            const values = settings === null ? {} : settings.value
            const defaults = snapshot !== null && snapshot.defaults !== null && typeof snapshot.defaults === 'object'
              ? snapshot.defaults
              : {}
            const routes = values.routes !== undefined ? values.routes : (snapshot === null ? undefined : snapshot.routes)
            setState({
              enabled: values.enabled === true,
              includeSubagents: values.includeSubagents !== undefined
                ? values.includeSubagents !== false
                : defaults.includeSubagents !== false,
              routes: normalizeRoutes(routes),
              cooldowns: normalizeCooldowns(snapshot === null ? undefined : snapshot.models),
            })
          })()
        }
        read()
        const off = host.subscribe(read)
        return () => { alive = false; off() }
      }, [host, t])

      /**
       * Leave the menu and open this plugin's own settings page.
       */
      const openSettingsPage = () => {
        if (navigation === undefined || navigation === null) {
          reportFailure(t('paneNavigateFailed'))
          return
        }
        dismiss()
        if (typeof navigation.openBundle === 'function') {
          navigation.openBundle(PKG)
          return
        }
        if (typeof navigation.openItem === 'function') {
          navigation.openItem(PKG)
          return
        }
        reportFailure(t('paneNavigateFailed'))
      }

      const now = Date.now()
      const rows = []
      if (state !== null) {
        for (let index = 0; index < state.routes.length; index += 1) {
          const row = state.routes[index]
          const cooldown = cooldownOf(state.cooldowns, row)
          const cooling = cooldown !== null && (cooldown.cooling === true || cooldown.until > now)
          rows.push(h('div', { key: `${row.provider}/${row.model}`, className: 'mrr-paneRow' },
            h('span', { className: 'mrr-panePriority' }, `P${index + 1}`),
            h('span', { className: 'mrr-paneName', title: `${row.provider} / ${row.model}` }, row.model),
            cooling
              ? h('span', { className: 'mrr-badge', 'data-state': 'cooling' },
                  t('paneCooling', { duration: formatDuration(Math.max(0, cooldown.until - now), t) }))
              : null,
          ))
        }
      }

      return h('div', { className: 'mrr-pane' },
        h('div', { className: 'mrr-paneNote' },
          state === null ? t('loading') : (state.enabled ? t('paneEnabled') : t('paneDisabled'))),
        error !== null ? h('div', { className: 'mrr-paneError', role: 'alert' }, error) : null,
        state !== null && rows.length === 0
          ? h('div', { className: 'mrr-paneNote' }, t('paneEmpty'))
          : null,
        rows.length === 0 ? null : h('div', { className: 'mrr-paneList' }, rows),
        h('button', {
          type: 'button',
          className: 'mrr-btn',
          autoFocus: true,
          onClick: openSettingsPage,
        }, t('paneOpenSettings')),
      )
    }

    // ------------------------------------------------------------------
    // Registration.
    // ------------------------------------------------------------------

    /**
     * Register this plugin's three slot entries.
     *
     * @param {object} ctx - a Client context with `slots` and `locale`.
     * @param {object} host - the Host bridge.
     * @returns {void}
     */
    function registerSlots(ctx, host) {
      const bind = () => ctx.locale.bind(NS)

      /**
       * Read the optional `pluginNavigation` service, used to jump from the
       * model-menu pane to this plugin's settings page.
       * @returns {object|undefined} the navigation face.
       */
      const navigation = () => {
        try {
          return ctx.get === undefined ? undefined : ctx.get('pluginNavigation')
        } catch (error) {
          return undefined
        }
      }

      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          {
            name: 'settings.section',
            id: PKG,
            order: 60,
            // `label` names the page in the settings navigation; it must be
            // the translated string, and it is re-read on every projection so
            // a locale switch is followed without re-registering.
            label: () => bind()('slotLabel'),
            locale: NS,
          },
          (slotProps) => h(SettingsPage, { ...slotProps, host, t: slotProps.t }),
        ),
      )

      ctx.slots.inject('conversation.input.model.options', () =>
        ctx.slots.register(
          {
            name: 'conversation.input.model.options',
            id: OPTION_ID,
            order: 10,
            locale: NS,
          },
          (slotProps) => h(ModelMenuOption, { ...slotProps, host, t: slotProps.t }),
        ),
      )

      ctx.slots.inject('conversation.input.model.pane', () =>
        ctx.slots.register(
          {
            name: 'conversation.input.model.pane',
            key: PANE_KEY,
            locale: NS,
          },
          (slotProps) => h(ModelMenuPane, {
            ...slotProps,
            host,
            t: slotProps.t,
            navigation: navigation(),
          }),
        ),
      )
    }

    return {
      // `remote` is deliberately NOT a hard dependency: the plugin must still
      // activate (and show an explanatory banner) on a host that does not
      // publish it. `remote.models` is never listed anywhere, because an old
      // host without that namespace would silently drop the whole plugin.
      inject: ['slots', 'locale'],
      async apply(ctx) {
        ensureCss()

        ctx.effect(() => ctx.locale.register(NS, 'en', DICTS.en), 'model-round-robin: dictionary (en)')
        ctx.effect(() => ctx.locale.register(NS, 'zh', DICTS.zh), 'model-round-robin: dictionary (zh)')

        // One bridge for the whole plugin lifetime; the Remote face is
        // published into it when the mount finishes.
        const host = createHostBridge()

        // The slots exist from the first frame, so the settings page is
        // reachable even before the Host half answers.
        registerSlots(ctx, host)

        // `remote` is soft: on a host without it this callback never runs and
        // the page keeps showing its "host not ready" banner.
        ctx.inject(['remote'], (remoteCtx) => {
          void (async () => {
            try {
              const disposeRemote = await remoteCtx.remote.$mount(TYPERT_REMOTE)
              remoteCtx.effect(() => () => { void disposeRemote() }, 'model-round-robin: remote mount')
              await remoteCtx.inject(
                ['slots', 'remote', `remote.${REMOTE}`],
                (scoped) => {
                  const face = scoped.remote === undefined ? undefined : scoped.remote[REMOTE]
                  host.attach(face, remoteCtx)
                },
              )
            } catch (error) {
              console.warn('[model-round-robin] remote mount failed:', error)
            }
          })()
        })
      },
    }
  },
})
