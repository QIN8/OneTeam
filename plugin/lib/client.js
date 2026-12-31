/* OneTeam — DSH web client half (module-loader bundle) */
(function () {
  try {
    window.__ModuleLoader__.load({
      id: 'dsh-oneteam',
      factory: function (require) {
        var module = { exports: {} }
        var exports = module.exports
        var React = require('react')
        var ReactDOM = require('react-dom')
        var h = React.createElement
        var API = '/dsh-oneteam/api'
        var POLL_MS = 1800
        var PANEL_ID = 'dsh-oneteam'
        var layoutRef = { current: null }

        // ------------------------------------------------------------ store
        var store = { open: false, data: null, connected: false, error: null, tab: 'overview', busy: {}, toast: null, agentDetailId: null }
        var listeners = new Set()
        function setStore(patch) {
          store = Object.assign({}, store, patch)
          listeners.forEach(function (fn) { try { fn(store) } catch (e) { /* ignore */ } })
        }
        function useStore() {
          var pair = React.useState(store)
          var set = pair[1]
          React.useEffect(function () {
            var fn = function (next) { set(next) }
            listeners.add(fn)
            set(store)
            return function () { listeners.delete(fn) }
          }, [])
          return pair[0]
        }
        function notify(kind, text) { setStore({ toast: { id: Date.now() + Math.random(), kind: kind, text: String(text || '') } }) }
        function setBusy(key, flag) {
          var next = Object.assign({}, store.busy)
          if (flag) next[key] = true; else delete next[key]
          setStore({ busy: next })
        }
        function anyBusy(s) { return Object.keys(s.busy || {}).length > 0 }

        // -------------------------------------------------------------- api
        function request(action, payload) {
          var body = Object.assign({ action: action }, payload || {})
          var got = false
          return fetch(API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }).then(function (res) {
            return res.text().then(function (txt) {
              var data
              try { data = txt ? JSON.parse(txt) : {} } catch (e) { throw new Error('服务返回了非 JSON 响应（HTTP ' + res.status + '）') }
              if (data && data.state) {
                got = true
                setStore({ data: data.state, connected: true, error: null })
              }
              if (!res.ok || !data || !data.ok) {
                var msg = (data && data.error && data.error.message) || ('请求失败（HTTP ' + res.status + '）')
                var err = new Error(msg)
                err.code = data && data.error && data.error.code
                throw err
              }
              return data
            })
          }).catch(function (err) {
            if (!got) setStore({ connected: false, error: err && err.message ? err.message : String(err) })
            throw err
          })
        }
        function refresh(silent) {
          if (refresh._inflight) return Promise.resolve(null)
          refresh._inflight = true
          return request('state', {}).catch(function (err) {
            if (!silent) notify('error', err.message || String(err))
            return null
          }).then(function (r) { refresh._inflight = false; return r })
        }
        function act(key, action, payload, okText) {
          if (store.busy && store.busy[key]) return Promise.resolve(null)
          setBusy(key, true)
          return request(action, payload || {}).then(function (data) {
            if (okText) notify('success', okText)
            return data
          }).catch(function (err) {
            notify('error', err && err.message ? err.message : String(err))
            return null
          }).then(function (data) { setBusy(key, false); return data })
        }

        // ---------------------------------------------------------- helpers
        function usd(v) {
          var n = Number(v || 0)
          if (!isFinite(n) || n === 0) return '$0.00'
          if (n < 0.01) return '$' + n.toFixed(4)
          return '$' + n.toFixed(2)
        }
        function fmtInt(n) {
          if (n === null || n === undefined) return '—'
          var x = Number(n)
          return isFinite(x) ? x.toLocaleString('en-US') : '—'
        }
        function fmtTokens(n) {
          if (n === null || n === undefined) return '—'
          var x = Number(n)
          if (!isFinite(x)) return '—'
          if (x >= 1000000) return (x / 1000000).toFixed(2) + 'M'
          if (x >= 1000) return (x / 1000).toFixed(1) + 'K'
          return String(x)
        }
        function timeStr(iso) {
          if (!iso) return '—'
          var d = new Date(iso)
          if (isNaN(d.getTime())) return String(iso)
          var p = function (x) { return x < 10 ? '0' + x : '' + x }
          return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
        }
        function dateTimeStr(iso) {
          if (!iso) return '—'
          var d = new Date(iso)
          if (isNaN(d.getTime())) return String(iso)
          var p = function (x) { return x < 10 ? '0' + x : '' + x }
          return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
        }
        function since(iso) {
          if (!iso) return ''
          var t = new Date(iso).getTime()
          if (isNaN(t)) return ''
          var s = Math.max(0, Math.round((Date.now() - t) / 1000))
          if (s < 60) return s + ' 秒前'
          if (s < 3600) return Math.round(s / 60) + ' 分钟前'
          return Math.round(s / 3600) + ' 小时前'
        }
        function duration(run) {
          if (!run || !run.startedAt) return '—'
          var a = new Date(run.startedAt).getTime()
          var b = run.endedAt ? new Date(run.endedAt).getTime() : Date.now()
          if (!isFinite(a) || !isFinite(b)) return '—'
          var s = Math.max(0, Math.round((b - a) / 1000))
          if (s < 60) return s + 's'
          return Math.floor(s / 60) + 'm ' + (s % 60) + 's'
        }
        function val(v) {
          if (v === null || v === undefined || v === '') return '—'
          return String(v)
        }
        function short(s, n) {
          s = String(s || '')
          return s.length > n ? s.slice(0, n - 1) + '…' : s
        }
        function classNames() {
          return Array.prototype.slice.call(arguments).filter(Boolean).join(' ')
        }
        function agentById(data, id) {
          return data && data.agents ? data.agents.find(function (a) { return a.id === id }) : null
        }
        function agentName(data, id) {
          var a = agentById(data, id)
          return a ? a.name : (id || '未分配')
        }
        function avatarStyle(id) {
          if (id === 'codex') return { background: 'linear-gradient(135deg,#dbe4ff,#7c83ff)' }
          if (id === 'codebuddy') return { background: 'linear-gradient(135deg,#6fc0ff,#3d7bff)' }
          if (id === 'doubao') return { background: 'linear-gradient(135deg,#ff9fc4,#ff5f95)' }
          if (id === 'dsh') return { background: 'linear-gradient(135deg,#55efd0,#14a898)' }
          if (id === 'pm') return { background: 'linear-gradient(135deg,#ffe19a,#f2a640)' }
          return { background: 'linear-gradient(135deg,#c5b8ff,#8d7bff)' }
        }
        function initials(name) {
          var s = String(name || '?').trim()
          if (!s) return '?'
          if (/^[\x00-\x7f]+$/.test(s)) return s.slice(0, 2).toUpperCase()
          return s.slice(0, 1)
        }
        var PROVIDER_LABEL = { codex: 'Codex CLI', codebuddy: 'CodeBuddy CLI', doubao: '豆包 CLI', dsh: 'DeepSeek Harness', pm: 'DeepSeek Harness · 产品经理' }
        function directorRankOf(a) { return a && a.isDirector ? (Number(a.directorRank) || 1) : 0 }
        function directorLabel(a) { var r = directorRankOf(a); return r === 1 ? '第一总监' : r === 2 ? '备用总监' : '项目总监' }
        function DirectorPill(props) {
          var a = props.agent
          if (!a || !a.isDirector) return null
          return h(Pill, { tone: directorRankOf(a) === 1 ? 'amber' : 'ok' }, h(Icon, { name: 'shield', size: 10 }), directorLabel(a))
        }
        function runKindLabel(r) {
          if (r && r.kind === 'work' && r.agentTitle && /总监/.test(r.agentTitle)) return '总监攻坚'
          return RUN_KIND[r && r.kind] || (r && r.kind) || '运行'
        }
        var PROJECT_STATUS = {
          draft: ['待拆解', 'muted'], running: ['进行中', 'run'], paused: ['已暂停', 'warn'], finalizing: ['总监终验中', 'run'],
          completed: ['已验收完成', 'ok'], needs_attention: ['待处理', 'err'], cancelled: ['已终止', 'muted'],
        }
        var TASK_STATUS = {
          pending: ['待委派', 'muted'], running: ['执行中', 'run'], reviewing: ['验收中', 'violet'], reworking: ['返工中', 'warn'],
          completed: ['已验收', 'ok'], failed: ['未通过', 'err'], cancelled: ['已取消', 'muted'], blocked: ['被阻塞', 'warn'],
        }
        var RUN_STATUS = { running: ['运行中', 'run'], completed: ['完成', 'ok'], failed: ['失败', 'err'], cancelled: ['已取消', 'muted'] }
        var EVENT_FILTERS = [
          ['all', '全部'], ['dispatch', '委派'], ['report', '回报'], ['review', '验收'], ['system', '系统'], ['cost', '成本'],
        ]
        var EVENT_TONE = { dispatch: 'cyan', report: 'mint', review: 'violet', system: 'muted', cost: 'amber' }
        var RUN_KIND = { requirements: '需求分析', plan: '项目拆解', work: '执行 / 攻坚', review: '组长验收', final_review: '总监终验', probe: '连通测试' }

        function Pill(props) {
          return h('span', { className: 'ot-pill ' + (props.tone || 'muted') + (props.className ? ' ' + props.className : '') }, props.dot ? h('i', { className: 'ot-pill-dot' }) : null, props.children)
        }
        function StatusPill(props) {
          var map = props.kind === 'task' ? TASK_STATUS : props.kind === 'run' ? RUN_STATUS : PROJECT_STATUS
          var it = map[props.status] || [props.status || '未知', 'muted']
          return h(Pill, { tone: it[1] }, it[0])
        }

        // ------------------------------------------------------------ icons
        var ICONS = {
          grid: ['M4 4h7v7H4z', 'M13 4h7v7h-7z', 'M4 13h7v7H4z', 'M13 13h7v7h-7z'],
          users: ['M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M23 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
          layers: ['M12 2L2 7l10 5 10-5-10-5z', 'M2 17l10 5 10-5', 'M2 12l10 5 10-5'],
          file: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M9 15l2 2 4-4'],
          cpu: ['M9 9h6v6H9z', 'M4 9h2M4 15h2M18 9h2M18 15h2M9 4v2M15 4v2M9 18v2M15 18v2', 'M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z'],
          coin: ['M12 2v20', 'M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6'],
          send: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4z'],
          clock: ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M12 6v6l4 2'],
          alert: ['M12 9v4', 'M12 17h.01', 'M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z'],
          plus: ['M12 5v14', 'M5 12h14'],
          close: ['M18 6L6 18', 'M6 6l12 12'],
          refresh: ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'],
          edit: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z'],
          trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6'],
          play: ['M7 4.5v15l12-7.5z'],
          pause: ['M8 5v14', 'M16 5v14'],
          check: ['M20 6L9 17l-5-5'],
          checkCircle: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'M22 4L12 14.01l-3-3'],
          xCircle: ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M15 9l-6 6', 'M9 9l6 6'],
          chevron: ['M9 18l6-6-6-6'],
          shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', 'M9 12l2 2 4-4'],
          copy: ['M9 9h11v11H9z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
          spark: ['M12 3l1.9 5.8L20 10l-5.2 3.6L16 20l-4-3-4 3 1.2-6.4L4 10l6.1-1.2z'],
          arrowRight: ['M5 12h14', 'M13 6l6 6-6 6'],
          inbox: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'],
          sliders: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'],
          folder: ['M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z'],
          terminal: ['M4 17l6-6-6-6', 'M12 19h8'],
          zap: ['M13 2L3 14h9l-1 8 10-12h-9l1-8z'],
        }
        function Icon(props) {
          var paths = ICONS[props.name] || ICONS.grid
          return h('svg', {
            viewBox: '0 0 24 24', width: props.size || 16, height: props.size || 16, fill: 'none', stroke: 'currentColor',
            strokeWidth: props.strokeWidth || 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
            style: Object.assign({ flexShrink: 0, display: 'block' }, props.style || {}),
          }, paths.map(function (d, i) { return h('path', { key: i, d: d }) }))
        }
        function Spinner() {
          return h('span', { className: 'ot-spinner' })
        }

        // -------------------------------------------------------------- css
        var CSS = `
.ot-backdrop{position:fixed;inset:0;z-index:4000;background:rgba(2,8,12,.74);backdrop-filter:blur(7px);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;animation:ot-fade .18s ease-out}
.ot-shell{--bg:#071117;--panel:#0b1a22;--line:rgba(110,185,172,.17);--line2:rgba(110,185,172,.27);--text:#e5f4f1;--muted:#84a6a4;--dim:#587779;--mint:#35e2c3;--cyan:#5cc8ff;--violet:#a69bff;--pink:#ff78a5;--amber:#ffc56a;--red:#ff7676;width:min(1600px,100%);height:calc(100vh - 32px);position:relative;display:flex;flex-direction:column;overflow:hidden;color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:13px;line-height:1.5;color-scheme:dark;background:radial-gradient(1100px 520px at 12% -10%,rgba(33,144,143,.22),transparent 62%),radial-gradient(900px 520px at 100% 0%,rgba(65,103,190,.16),transparent 58%),linear-gradient(180deg,#07141b,#061116 70%);border:1px solid rgba(62,218,194,.24);border-radius:18px;box-shadow:0 34px 90px rgba(0,0,0,.66),inset 0 1px 0 rgba(255,255,255,.045);box-sizing:border-box}
.ot-shell *,.ot-backdrop *{box-sizing:border-box}
.ot-shell button,.ot-shell input,.ot-shell select,.ot-shell textarea{font-family:inherit}
.ot-shell ::-webkit-scrollbar{width:7px;height:7px}
.ot-shell ::-webkit-scrollbar-thumb{background:rgba(120,180,172,.22);border-radius:99px}
.ot-shell ::-webkit-scrollbar-thumb:hover{background:rgba(120,180,172,.38)}
.ot-shell ::-webkit-scrollbar-track{background:transparent}
.ot-shell button:focus-visible,.ot-shell input:focus-visible,.ot-shell select:focus-visible,.ot-shell textarea:focus-visible{outline:2px solid rgba(53,226,195,.55);outline-offset:1px}
@keyframes ot-fade{from{opacity:0}to{opacity:1}}
@keyframes ot-up{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}
@keyframes ot-pulse{0%{box-shadow:0 0 0 0 rgba(53,226,195,.55)}70%{box-shadow:0 0 0 6px rgba(53,226,195,0)}100%{box-shadow:0 0 0 0 rgba(53,226,195,0)}}
@keyframes ot-spin{to{transform:rotate(360deg)}}
@keyframes ot-shimmer{0%{background-position:-260px 0}100%{background-position:260px 0}}
.ot-top{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:15px 22px 11px;flex-shrink:0}
.ot-brand{display:flex;align-items:center;gap:11px;min-width:0}
.ot-logo{width:39px;height:39px;border-radius:11px;background:linear-gradient(140deg,#4cf0d4,#158f95 70%,#1a6d85);color:#031b1a;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:15px;letter-spacing:-.6px;box-shadow:0 0 24px rgba(53,226,195,.28),inset 0 1px 0 rgba(255,255,255,.45);flex-shrink:0}
.ot-brand-title{font-size:18px;font-weight:760;letter-spacing:.2px;line-height:1.25;white-space:nowrap}
.ot-brand-sub{font-size:11.5px;color:var(--muted);margin-top:2px;letter-spacing:.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ot-top-right{display:flex;align-items:center;gap:8px;flex-shrink:0}
.ot-conn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 11px;border-radius:99px;font-size:11px;font-weight:650;border:1px solid var(--line);background:rgba(255,255,255,.03);color:var(--muted);white-space:nowrap}
.ot-conn i{width:6px;height:6px;border-radius:50%;background:var(--dim);display:inline-block}
.ot-conn.on{color:#8cebd9;border-color:rgba(53,226,195,.28);background:rgba(53,226,195,.07)}
.ot-conn.on i{background:var(--mint);box-shadow:0 0 8px rgba(53,226,195,.8)}
.ot-conn.off{color:#ffaaaa;border-color:rgba(255,118,118,.3);background:rgba(255,118,118,.07)}
.ot-conn.off i{background:var(--red)}
.ot-iconbtn{width:31px;height:31px;border-radius:9px;border:1px solid var(--line);background:rgba(255,255,255,.03);color:var(--muted);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transition:all .15s}
.ot-iconbtn:hover{color:var(--mint);border-color:rgba(53,226,195,.35);background:rgba(53,226,195,.07)}
.ot-nav{display:flex;align-items:center;gap:2px;padding:0 18px;border-bottom:1px solid var(--line);flex-shrink:0;flex-wrap:wrap}
.ot-tab{appearance:none;background:transparent;border:none;border-bottom:2px solid transparent;color:var(--muted);padding:9px 13px 10px;font-size:13px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:7px;transition:color .15s,border-color .15s;margin-bottom:-1px;white-space:nowrap}
.ot-tab:hover{color:var(--text)}
.ot-tab.active{color:var(--mint);border-bottom-color:var(--mint)}
.ot-tab-badge{font-size:10px;min-width:18px;height:17px;line-height:17px;padding:0 5px;border-radius:99px;background:rgba(53,226,195,.14);color:var(--mint);font-weight:700;text-align:center}
.ot-nav-right{margin-left:auto;display:flex;align-items:center;gap:7px;padding:6px 0;font-size:11.5px;color:var(--dim);flex-wrap:wrap}
.ot-nav-pill{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:99px;background:rgba(255,255,255,.035);border:1px solid var(--line);color:var(--muted)}
.ot-body{flex:1;min-height:0;overflow-y:auto;padding:16px 22px 24px;scroll-behavior:smooth}
.ot-page{display:flex;flex-direction:column;gap:13px;animation:ot-up .2s ease-out}
.ot-card{background:linear-gradient(180deg,rgba(15,35,44,.92),rgba(9,23,30,.94));border:1px solid var(--line);border-radius:14px;padding:15px 17px;box-shadow:0 10px 26px rgba(0,0,0,.16),inset 0 1px 0 rgba(255,255,255,.028);position:relative;min-width:0}
.ot-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:11px}
.ot-card-title{font-size:14px;font-weight:720;display:flex;align-items:center;gap:8px;line-height:1.3;color:var(--text)}
.ot-card-title .ot-ic{color:var(--mint)}
.ot-card-sub{font-size:11px;color:var(--dim);margin-top:3px;line-height:1.5}
.ot-card-side{font-size:11px;color:var(--muted);display:flex;align-items:center;gap:6px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end}
.ot-kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:11px}
.ot-kpi{border-radius:14px;border:1px solid var(--line);background:linear-gradient(165deg,rgba(17,38,47,.94),rgba(9,23,30,.94));padding:13px 15px;display:flex;flex-direction:column;gap:8px;min-height:106px;position:relative;overflow:hidden;min-width:0}
.ot-kpi::after{content:"";position:absolute;width:120px;height:120px;border-radius:50%;right:-40px;top:-50px;background:radial-gradient(circle,rgba(53,226,195,.12),transparent 68%);pointer-events:none}
.ot-kpi-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ot-kpi-label{font-size:11.5px;color:var(--muted);font-weight:600;letter-spacing:.2px;white-space:nowrap}
.ot-kpi-ic{width:27px;height:27px;border-radius:8px;display:flex;align-items:center;justify-content:center;background:rgba(53,226,195,.1);color:var(--mint);flex-shrink:0}
.ot-kpi-val{font-size:25px;font-weight:770;letter-spacing:-.5px;line-height:1.15;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ot-kpi-sub{font-size:10.5px;color:var(--dim);line-height:1.45;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ot-kpi.tone-cyan .ot-kpi-ic{background:rgba(92,200,255,.11);color:var(--cyan)} .ot-kpi.tone-cyan::after{background:radial-gradient(circle,rgba(92,200,255,.12),transparent 68%)}
.ot-kpi.tone-violet .ot-kpi-ic{background:rgba(166,155,255,.12);color:var(--violet)} .ot-kpi.tone-violet::after{background:radial-gradient(circle,rgba(166,155,255,.13),transparent 68%)}
.ot-kpi.tone-pink .ot-kpi-ic{background:rgba(255,120,165,.11);color:var(--pink)} .ot-kpi.tone-pink::after{background:radial-gradient(circle,rgba(255,120,165,.11),transparent 68%)}
.ot-kpi.tone-amber .ot-kpi-ic{background:rgba(255,197,106,.11);color:var(--amber)} .ot-kpi.tone-amber::after{background:radial-gradient(circle,rgba(255,197,106,.11),transparent 68%)}
.ot-grid-2{display:grid;grid-template-columns:minmax(0,1.06fr) minmax(0,.94fr);gap:13px;align-items:stretch}
.ot-net-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
.ot-node{appearance:none;text-align:left;color:inherit;font:inherit;background:linear-gradient(180deg,rgba(18,41,50,.9),rgba(10,26,33,.92));border:1px solid rgba(120,180,170,.15);border-radius:12px;padding:11px 12px;cursor:pointer;transition:all .17s;display:flex;flex-direction:column;gap:7px;position:relative;overflow:hidden;min-width:0}
.ot-node:hover{border-color:rgba(53,226,195,.45);transform:translateY(-1px);background:linear-gradient(180deg,rgba(21,48,57,.94),rgba(11,29,36,.94))}
.ot-node.is-director{grid-column:1/-1;background:linear-gradient(125deg,rgba(21,56,58,.9),rgba(11,30,37,.94));border-color:rgba(53,226,195,.32)}
.ot-node.is-first-director{background:linear-gradient(125deg,rgba(61,49,25,.9),rgba(11,30,37,.94));border-color:rgba(255,197,106,.4)}
.ot-node.is-first-director:hover{border-color:rgba(255,197,106,.68);box-shadow:0 0 0 1px rgba(255,197,106,.12),0 14px 32px rgba(0,0,0,.28)}
.ot-node.is-working{border-color:rgba(53,226,195,.55);box-shadow:0 0 0 1px rgba(53,226,195,.1),0 0 26px rgba(53,226,195,.09)}
.ot-node.is-offline{opacity:.62}
.ot-node-head{display:flex;align-items:center;gap:9px;min-width:0}
.ot-avatar{width:34px;height:34px;border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:850;color:#041518;letter-spacing:.2px;flex-shrink:0;box-shadow:inset 0 1px 0 rgba(255,255,255,.35)}
.ot-avatar.lg{width:44px;height:44px;border-radius:12px;font-size:15px}
.ot-node-nameline{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}
.ot-node-name{font-size:13px;font-weight:720;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.ot-node-role{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
.ot-node-body{display:flex;flex-direction:column;gap:3px;min-width:0}
.ot-node-status{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted);min-width:0}
.ot-node-status span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ot-node-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10.5px;color:var(--dim);border-top:1px dashed rgba(120,180,170,.12);padding-top:6px;margin-top:1px}
.ot-node-foot b{color:var(--muted);font-weight:650}
.ot-dot{width:7px;height:7px;border-radius:50%;display:inline-block;background:var(--dim);flex-shrink:0}
.ot-dot.working{background:var(--mint);animation:ot-pulse 1.8s infinite}
.ot-dot.idle{background:#7fa3a2}
.ot-dot.offline{background:var(--red)}
.ot-flow{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:10px;padding:7px 9px;border-radius:10px;background:rgba(255,255,255,.022);border:1px dashed rgba(120,180,170,.15);font-size:10.5px;color:var(--muted);line-height:1.8}
.ot-flow-step{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.ot-flow-num{width:15px;height:15px;border-radius:50%;background:rgba(53,226,195,.13);color:var(--mint);font-size:9px;font-weight:750;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}
.ot-flow-arrow{color:rgba(120,180,170,.35);display:inline-flex}
.ot-filters{display:flex;gap:5px;flex-wrap:wrap;margin-bottom:8px}
.ot-chip-btn{appearance:none;border:1px solid var(--line);background:rgba(255,255,255,.025);color:var(--muted);font-size:10.5px;font-weight:600;padding:3px 9px;border-radius:99px;cursor:pointer;transition:all .14s;white-space:nowrap}
.ot-chip-btn:hover{color:var(--text);border-color:var(--line2)}
.ot-chip-btn.active{background:rgba(53,226,195,.11);border-color:rgba(53,226,195,.32);color:var(--mint)}
.ot-events{display:flex;flex-direction:column;max-height:270px;overflow-y:auto;padding-right:4px}
.ot-event{display:flex;gap:9px;padding:7px 6px;border-radius:8px;border-bottom:1px solid rgba(120,180,170,.075);cursor:pointer;transition:background .12s;min-width:0}
.ot-event:hover{background:rgba(255,255,255,.03)}
.ot-event.selected{background:rgba(53,226,195,.065)}
.ot-event-time{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10px;color:var(--dim);flex-shrink:0;width:46px;padding-top:2px}
.ot-event-main{min-width:0;flex:1}
.ot-event-title{font-size:12px;font-weight:600;color:#d8ece9;display:flex;align-items:center;gap:6px;min-width:0}
.ot-event-title span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ot-event-detail{font-size:10.5px;color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
.ot-event-tag{font-size:9px;font-weight:700;padding:1px 5px;border-radius:4px;background:rgba(255,255,255,.06);color:var(--muted);flex-shrink:0;letter-spacing:.2px}
.ot-event-tag.cyan{color:var(--cyan);background:rgba(92,200,255,.1)}
.ot-event-tag.mint{color:var(--mint);background:rgba(53,226,195,.1)}
.ot-event-tag.violet{color:var(--violet);background:rgba(166,155,255,.11)}
.ot-event-tag.amber{color:var(--amber);background:rgba(255,197,106,.1)}
.ot-event-tag.err{color:var(--red);background:rgba(255,118,118,.1)}
.ot-event-full{margin-top:7px;border-radius:9px;background:rgba(0,0,0,.24);border:1px solid var(--line);padding:8px 10px;font-size:11.5px;color:#adc9c6;white-space:pre-wrap;word-break:break-word;line-height:1.65;max-height:118px;overflow:auto;animation:ot-up .16s ease-out}
.ot-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px;padding:24px 12px;color:var(--dim);font-size:12px;text-align:center;line-height:1.7}
.ot-empty .ot-empty-ic{opacity:.45;color:var(--muted)}
.ot-empty b{color:var(--muted);font-weight:650}
.ot-mini-list{display:flex;flex-direction:column}
.ot-mini-task{display:flex;align-items:center;gap:9px;padding:8px 4px;border-bottom:1px solid rgba(120,180,170,.08);cursor:pointer;border-radius:7px;transition:background .12s;min-width:0}
.ot-mini-task:last-child{border-bottom:none}
.ot-mini-task:hover{background:rgba(255,255,255,.03)}
.ot-mini-idx{font-family:ui-monospace,Consolas,monospace;font-size:10px;color:var(--dim);width:20px;flex-shrink:0}
.ot-mini-main{min-width:0;flex:1}
.ot-mini-title{font-size:12.5px;font-weight:600;color:#d9ecea;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ot-mini-sub{font-size:10.5px;color:var(--dim);margin-top:2px;display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.ot-mini-right{display:flex;align-items:center;gap:6px;flex-shrink:0}
.ot-cost-row{display:flex;align-items:center;gap:9px;padding:6px 0}
.ot-cost-dot{width:8px;height:8px;border-radius:3px;flex-shrink:0}
.ot-cost-name{width:74px;font-size:11.5px;color:#c7dfdc;font-weight:600;flex-shrink:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ot-cost-bar{flex:1;height:6px;border-radius:99px;background:rgba(255,255,255,.055);overflow:hidden;min-width:30px}
.ot-cost-bar i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,rgba(53,226,195,.8),rgba(92,200,255,.8))}
.ot-cost-val{font-family:ui-monospace,Consolas,monospace;font-size:11px;color:#d8ece9;width:68px;text-align:right;flex-shrink:0;font-variant-numeric:tabular-nums}
.ot-cost-meta{font-size:10.5px;color:var(--dim);margin-top:8px;line-height:1.65}
.ot-cost-foot{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-top:9px;padding-top:9px;border-top:1px solid rgba(120,180,170,.1);font-size:10.5px;color:var(--dim)}
.ot-progress{height:6px;border-radius:99px;background:rgba(255,255,255,.06);overflow:hidden;min-width:40px}
.ot-progress>i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,#2de2c2,#5cc8ff);transition:width .3s ease}
.ot-progress.amber>i{background:linear-gradient(90deg,#ffc56a,#ff8f6b)}
.ot-progress.red>i{background:linear-gradient(90deg,#ff8a7a,#ff5c78)}
.ot-pill{display:inline-flex;align-items:center;gap:4px;padding:1.5px 7px;border-radius:99px;font-size:10px;font-weight:700;line-height:1.55;white-space:nowrap;border:1px solid transparent;letter-spacing:.1px}
.ot-pill-dot{width:5px;height:5px;border-radius:50%;background:currentColor;display:inline-block}
.ot-pill.muted{color:#9bb4b3;background:rgba(143,170,170,.09);border-color:rgba(143,170,170,.16)}
.ot-pill.ok{color:#7ff0d6;background:rgba(53,226,195,.1);border-color:rgba(53,226,195,.24)}
.ot-pill.run{color:#8edcff;background:rgba(92,200,255,.11);border-color:rgba(92,200,255,.26)}
.ot-pill.violet{color:#c5bdff;background:rgba(166,155,255,.12);border-color:rgba(166,155,255,.25)}
.ot-pill.warn{color:#ffd591;background:rgba(255,197,106,.1);border-color:rgba(255,197,106,.25)}
.ot-pill.err{color:#ffa6a6;background:rgba(255,118,118,.1);border-color:rgba(255,118,118,.26)}
.ot-pill.cyan{color:#8edcff;background:rgba(92,200,255,.1);border-color:rgba(92,200,255,.22)}
.ot-pill.amber{color:#ffd591;background:rgba(255,197,106,.1);border-color:rgba(255,197,106,.22)}
.ot-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;height:31px;padding:0 11px;border-radius:9px;border:1px solid var(--line2);background:rgba(255,255,255,.035);color:var(--text);font-size:12px;font-weight:620;cursor:pointer;transition:all .15s;white-space:nowrap;line-height:1}
.ot-btn:hover{background:rgba(255,255,255,.075);border-color:rgba(120,180,170,.4)}
.ot-btn:disabled{opacity:.42;cursor:not-allowed;filter:saturate(.6)}
.ot-btn.primary{background:linear-gradient(135deg,#38e6c7,#1fb2aa);color:#031b19;border-color:transparent;font-weight:720;box-shadow:0 4px 16px rgba(45,226,194,.2)}
.ot-btn.primary:hover{filter:brightness(1.08);background:linear-gradient(135deg,#45efd1,#23c1b7)}
.ot-btn.warn{color:#ffd591;border-color:rgba(255,197,106,.32);background:rgba(255,197,106,.075)}
.ot-btn.warn:hover{background:rgba(255,197,106,.13)}
.ot-btn.danger{color:#ffaaaa;border-color:rgba(255,118,118,.3);background:rgba(255,118,118,.065)}
.ot-btn.danger:hover{background:rgba(255,118,118,.12)}
.ot-btn.ghost{background:transparent}
.ot-btn.violet{color:#d2ccff;border-color:rgba(166,155,255,.32);background:rgba(166,155,255,.085)}
.ot-btn.sm{height:26px;padding:0 8px;font-size:11px;border-radius:7px;gap:4px}
.ot-btn.icon{width:29px;height:29px;padding:0;flex-shrink:0}
.ot-btn.link{background:transparent;border-color:transparent;color:var(--mint);padding:0 4px;height:24px}
.ot-btn.link:hover{background:rgba(53,226,195,.07)}
.ot-spinner{width:12px;height:12px;border-radius:50%;border:2px solid rgba(255,255,255,.22);border-top-color:currentColor;display:inline-block;animation:ot-spin .75s linear infinite;flex-shrink:0}
.ot-toolbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.ot-toolbar-left{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.ot-toolbar-right{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ot-select{appearance:none;background:rgba(4,14,18,.78);border:1px solid rgba(120,180,170,.23);color:var(--text);border-radius:9px;padding:7px 28px 7px 10px;font-size:12.5px;font-weight:600;outline:none;cursor:pointer;max-width:min(360px,60vw);color-scheme:dark;background-image:linear-gradient(45deg,transparent 50%,var(--muted) 50%),linear-gradient(135deg,var(--muted) 50%,transparent 50%);background-position:calc(100% - 15px) 50%,calc(100% - 11px) 50%;background-size:4px 4px,4px 4px;background-repeat:no-repeat}
.ot-select:hover{border-color:rgba(53,226,195,.4)}
.ot-select.compact{min-width:150px;padding-top:5px;padding-bottom:5px;font-size:11.5px}
.ot-input,.ot-textarea{background:rgba(4,14,18,.78);border:1px solid rgba(120,180,170,.22);color:var(--text);border-radius:9px;padding:8px 10px;font-size:12.5px;outline:none;width:100%;transition:border-color .15s,box-shadow .15s;color-scheme:dark}
.ot-input:focus,.ot-textarea:focus,.ot-select:focus{border-color:rgba(53,226,195,.55);box-shadow:0 0 0 3px rgba(53,226,195,.1)}
.ot-input::placeholder,.ot-textarea::placeholder{color:#4d686a}
.ot-textarea{min-height:70px;resize:vertical;line-height:1.65;font-family:inherit}
.ot-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.ot-label{font-size:11.5px;color:#a6c1bf;font-weight:620;display:flex;align-items:center;gap:4px}
.ot-label em{color:var(--red);font-style:normal}
.ot-hint{font-size:10.5px;color:var(--dim);line-height:1.55}
.ot-form-grid{display:grid;grid-template-columns:1fr 1fr;gap:11px}
.ot-form-grid .span2{grid-column:1/-1}
.ot-check{display:flex;align-items:flex-start;gap:7px;font-size:12px;color:#c9e0dd;cursor:pointer;line-height:1.5}
.ot-check input{accent-color:#35e2c3;margin:2px 0 0;flex-shrink:0;width:14px;height:14px}
.ot-alert{display:flex;align-items:flex-start;gap:8px;padding:8px 11px;border-radius:10px;font-size:11.5px;line-height:1.65;border:1px solid rgba(255,118,118,.25);background:rgba(255,118,118,.065);color:#ffb3b3;white-space:pre-wrap;word-break:break-word}
.ot-alert.info{border-color:rgba(92,200,255,.25);background:rgba(92,200,255,.06);color:#b5e5ff}
.ot-alert.ok{border-color:rgba(53,226,195,.24);background:rgba(53,226,195,.055);color:#a8f1e1}
.ot-alert.warn{border-color:rgba(255,197,106,.25);background:rgba(255,197,106,.06);color:#ffdca6}
.ot-project-card{padding:16px 18px}
.ot-project-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap}
.ot-project-titleline{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ot-project-name{font-size:19px;font-weight:760;letter-spacing:.1px;line-height:1.3;margin:0}
.ot-project-goal{font-size:12.5px;color:#a6c1bf;line-height:1.7;margin:7px 0 0;white-space:pre-wrap;word-break:break-word;max-width:980px}
.ot-project-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px}
.ot-meta-chip{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:7px;background:rgba(255,255,255,.032);border:1px solid rgba(120,180,170,.11);font-size:10.5px;color:var(--muted);max-width:100%;min-width:0}
.ot-meta-chip b{color:#c6dedb;font-weight:600}
.ot-meta-chip span.v{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:430px}
.ot-project-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex-shrink:0}
.ot-progress-row{display:flex;align-items:center;gap:10px;margin-top:13px}
.ot-progress-row .ot-progress{flex:1}
.ot-progress-label{font-size:11px;color:var(--muted);white-space:nowrap;font-variant-numeric:tabular-nums}
.ot-task-stats{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px}
.ot-stat-pill{display:inline-flex;align-items:center;gap:5px;font-size:10.5px;color:var(--muted);padding:2px 8px;border-radius:7px;background:rgba(255,255,255,.025);border:1px solid rgba(120,180,170,.1)}
.ot-stat-pill b{color:var(--text);font-weight:700;font-variant-numeric:tabular-nums}
.ot-tasks{display:flex;flex-direction:column;gap:7px}
.ot-task{border:1px solid rgba(120,180,170,.14);background:rgba(10,26,33,.7);border-radius:12px;overflow:hidden;transition:border-color .16s,background .16s}
.ot-task:hover{border-color:rgba(120,180,170,.27)}
.ot-task.open{border-color:rgba(53,226,195,.29);background:rgba(12,31,39,.9)}
.ot-task.status-failed{border-left:3px solid rgba(255,118,118,.6)}
.ot-task.status-running,.ot-task.status-reviewing,.ot-task.status-reworking{border-left:3px solid rgba(53,226,195,.55)}
.ot-task-head{display:flex;align-items:center;gap:10px;padding:10px 12px;cursor:pointer;user-select:none;min-width:0}
.ot-task-no{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10.5px;color:var(--dim);width:21px;flex-shrink:0}
.ot-task-main{min-width:0;flex:1}
.ot-task-titleline{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.ot-task-title{font-size:13px;font-weight:650;color:var(--text);line-height:1.45}
.ot-task-sub{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;font-size:10.5px;color:var(--dim)}
.ot-task-sub b{color:#a9c4c2;font-weight:600}
.ot-task-right{display:flex;align-items:center;gap:7px;flex-shrink:0}
.ot-chevron{color:var(--dim);transition:transform .17s;display:inline-flex}
.ot-task.open .ot-chevron{transform:rotate(90deg);color:var(--mint)}
.ot-task-body{padding:11px 13px 12px 43px;border-top:1px solid rgba(120,180,170,.09);display:flex;flex-direction:column;gap:10px;animation:ot-up .16s ease-out}
.ot-kv-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.ot-kv-label{font-size:9.5px;color:var(--dim);text-transform:uppercase;letter-spacing:.09em;margin-bottom:3px;font-weight:650}
.ot-kv-text{font-size:12px;color:#b9d4d1;line-height:1.65;white-space:pre-wrap;word-break:break-word}
.ot-report-box{border-radius:10px;padding:9px 11px;background:rgba(53,226,195,.05);border:1px solid rgba(53,226,195,.17)}
.ot-report-box.reject{background:rgba(255,118,118,.055);border-color:rgba(255,118,118,.23)}
.ot-report-box.pending{background:rgba(255,197,106,.045);border-color:rgba(255,197,106,.18)}
.ot-report-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:11.5px;font-weight:700;color:#a8f1e1;margin-bottom:4px}
.ot-report-box.reject .ot-report-head{color:#ffb0b0}
.ot-report-box.pending .ot-report-head{color:#ffd590}
.ot-report-text{margin:0;font-family:inherit;font-size:12px;line-height:1.7;color:#c9e0dd;white-space:pre-wrap;word-break:break-word}
.ot-report-issues{margin:5px 0 0;padding-left:17px;font-size:11.5px;color:#c6dedb;line-height:1.75}
.ot-task-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.ot-task-foot .ot-hint{font-family:ui-monospace,Consolas,monospace;font-size:10px}
.ot-modal-backdrop{position:fixed;inset:0;z-index:4100;background:rgba(2,8,12,.76);backdrop-filter:blur(5px);display:flex;align-items:center;justify-content:center;padding:18px;animation:ot-fade .15s ease-out}
.ot-modal{width:min(640px,100%);max-height:calc(100vh - 44px);overflow-y:auto;background:linear-gradient(180deg,#0f242d,#08171e);border:1px solid rgba(53,226,195,.27);border-radius:16px;box-shadow:0 34px 90px rgba(0,0,0,.65),inset 0 1px 0 rgba(255,255,255,.04);padding:17px 19px 18px;animation:ot-up .18s ease-out}
.ot-modal.wide{width:min(780px,100%)}
.ot-modal-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:13px}
.ot-modal-title{font-size:16px;font-weight:730;display:flex;align-items:center;gap:8px}
.ot-modal-sub{font-size:11px;color:var(--dim);margin-top:3px;line-height:1.55}
.ot-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:7px;flex-wrap:wrap;margin-top:15px;padding-top:12px;border-top:1px solid var(--line)}
.ot-toast{position:fixed;top:24px;right:24px;z-index:4300;max-width:min(460px,calc(100vw - 48px));display:flex;align-items:flex-start;gap:8px;padding:10px 12px;border-radius:11px;font-size:12px;line-height:1.6;background:#0f2b31;border:1px solid rgba(53,226,195,.36);box-shadow:0 18px 44px rgba(0,0,0,.5);color:#c9f4ec;animation:ot-up .18s ease-out}
.ot-toast.error{background:#2a181c;border-color:rgba(255,118,118,.4);color:#ffc2c2}
.ot-toast.info{background:#102231;border-color:rgba(92,200,255,.35);color:#bfe8ff}
.ot-toast-close{appearance:none;background:transparent;border:none;color:inherit;opacity:.65;cursor:pointer;padding:0 2px;margin-left:4px;font-size:15px;line-height:1.2}
.ot-toast-close:hover{opacity:1}
.ot-team-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(285px,1fr));gap:12px;align-items:stretch}
.ot-agent-card{background:linear-gradient(180deg,rgba(15,36,45,.92),rgba(9,23,30,.95));border:1px solid var(--line);border-radius:14px;padding:15px 15px 14px;display:flex;flex-direction:column;gap:10px;min-width:0;position:relative;overflow:hidden}
.ot-agent-card.director{border-color:rgba(53,226,195,.34);background:linear-gradient(170deg,rgba(17,45,49,.95),rgba(9,25,32,.96))}
.ot-agent-card.director::before{content:"";position:absolute;left:0;right:0;top:0;height:2px;background:linear-gradient(90deg,transparent,rgba(53,226,195,.75),transparent)}
.ot-agent-card.first-director{border-color:rgba(255,197,106,.4);background:linear-gradient(170deg,rgba(44,36,22,.95),rgba(9,25,32,.96))}
.ot-agent-card.first-director::before{background:linear-gradient(90deg,transparent,rgba(255,197,106,.85),transparent)}
.ot-subline-warn{color:#ffd591}
.ot-agent-card.disabled{opacity:.7}
.ot-agent-head{display:flex;align-items:center;gap:10px;min-width:0}
.ot-agent-headmain{min-width:0;flex:1}
.ot-agent-nameline{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ot-agent-name{font-size:15px;font-weight:740;line-height:1.35}
.ot-agent-title{font-size:11.5px;color:var(--muted);margin-top:1px}
.ot-agent-provider{display:flex;align-items:center;justify-content:space-between;gap:7px;flex-wrap:wrap}
.ot-provider-chip{font-family:ui-monospace,Consolas,monospace;font-size:9.5px;letter-spacing:.25px;color:var(--dim);background:rgba(255,255,255,.03);border:1px solid rgba(120,180,170,.11);padding:2px 6px;border-radius:5px;text-transform:uppercase}
.ot-dept{font-size:10.5px;color:var(--muted);display:inline-flex;align-items:center;gap:4px}
.ot-tags{display:flex;gap:5px;flex-wrap:wrap}
.ot-tag{font-size:10.5px;padding:2px 7px;border-radius:6px;background:rgba(255,255,255,.043);border:1px solid rgba(120,180,170,.11);color:#a9c5c3;line-height:1.6}
.ot-persona{font-size:11.5px;line-height:1.68;color:var(--muted);background:rgba(0,0,0,.17);border-left:2px solid rgba(53,226,195,.34);padding:7px 10px;border-radius:0 8px 8px 0;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap}
.ot-agent-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.ot-agent-stat{background:rgba(0,0,0,.19);border:1px solid rgba(120,180,170,.09);border-radius:8px;padding:6px 8px;min-width:0}
.ot-agent-stat-label{font-size:9.5px;color:var(--dim);letter-spacing:.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ot-agent-stat-val{font-size:12.5px;font-weight:680;color:#d6ebe8;margin-top:1px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ot-agent-avail{font-size:10.5px;color:var(--dim);line-height:1.6;word-break:break-word}
.ot-agent-avail.err{color:#ffaeae}
.ot-agent-probe{font-size:10.5px;border-radius:8px;padding:5px 8px;line-height:1.55;word-break:break-word}
.ot-agent-probe.ok{background:rgba(53,226,195,.07);color:#9decdc;border:1px solid rgba(53,226,195,.2)}
.ot-agent-probe.err{background:rgba(255,118,118,.07);color:#ffb1b1;border:1px solid rgba(255,118,118,.2)}
.ot-agent-probe.pending{background:rgba(92,200,255,.06);color:#9ddcff;border:1px solid rgba(92,200,255,.18)}
.ot-agent-actions{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:auto;padding-top:4px}
.ot-report-layout{display:grid;grid-template-columns:minmax(0,1.22fr) minmax(0,.78fr);gap:13px;align-items:start}
.ot-report-md{margin:0;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.7px;line-height:1.78;white-space:pre-wrap;word-break:break-word;background:rgba(0,0,0,.23);border:1px solid var(--line);border-radius:10px;padding:13px 15px;max-height:590px;overflow:auto;color:#cfe6e3}
.ot-verdict{display:flex;align-items:center;gap:12px;flex-wrap:wrap;border-radius:12px;padding:12px 14px;border:1px solid var(--line);background:rgba(255,255,255,.025)}
.ot-verdict.pass{border-color:rgba(53,226,195,.28);background:rgba(53,226,195,.055)}
.ot-verdict.reject{border-color:rgba(255,118,118,.3);background:rgba(255,118,118,.06)}
.ot-verdict-score{font-size:30px;font-weight:800;line-height:1;font-variant-numeric:tabular-nums}
.ot-verdict.pass .ot-verdict-score{color:var(--mint)} .ot-verdict.reject .ot-verdict-score{color:var(--red)}
.ot-runs{display:flex;flex-direction:column;gap:6px;max-height:300px;overflow:auto;padding-right:3px}
.ot-run{border:1px solid rgba(120,180,170,.12);background:rgba(0,0,0,.15);border-radius:9px;overflow:hidden}
.ot-run-head{display:flex;align-items:center;gap:7px;padding:7px 9px;cursor:pointer;min-width:0;flex-wrap:wrap}
.ot-run-title{font-size:11.5px;font-weight:600;color:#cfe3e0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:70px;flex:1}
.ot-run-body{padding:8px 10px 9px;border-top:1px solid rgba(120,180,170,.09);animation:ot-up .15s ease-out}
.ot-run-pre{margin:0;font-family:ui-monospace,Consolas,monospace;font-size:10.5px;line-height:1.65;white-space:pre-wrap;word-break:break-word;color:#b8d2cf;max-height:220px;overflow:auto}
.ot-overview-empty{padding:30px 16px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:9px;color:var(--muted)}
.ot-overview-empty h3{margin:0;font-size:15px;font-weight:700;color:var(--text)}
.ot-overview-empty p{margin:0;font-size:12px;color:var(--dim);line-height:1.7;max-width:460px}
.ot-section-title{font-size:12.5px;font-weight:700;color:#d4e9e6;display:flex;align-items:center;gap:6px;margin:1px 0 -2px}
.ot-inline{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ot-mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.ot-modal.xl{width:min(960px,100%)}
.ot-import-steps{display:flex;gap:6px;flex-wrap:wrap;margin:2px 0 11px;font-size:10.5px;color:var(--dim)}
.ot-import-step{display:inline-flex;align-items:center;padding:3px 9px;border-radius:99px;background:rgba(255,255,255,.035);border:1px solid var(--line)}
.ot-import-step.on{color:#9decdc;border-color:rgba(53,226,195,.32);background:rgba(53,226,195,.075)}
.ot-import-folder{display:flex;align-items:center;gap:12px;padding:13px 14px;border:1px dashed rgba(53,226,195,.32);border-radius:12px;background:rgba(53,226,195,.04);flex-wrap:wrap}
.ot-import-folder.chosen{border-style:solid;border-color:rgba(53,226,195,.42);background:rgba(53,226,195,.075)}
.ot-import-folder-ic{width:42px;height:42px;border-radius:11px;display:flex;align-items:center;justify-content:center;background:rgba(53,226,195,.12);color:var(--mint);flex-shrink:0}
.ot-import-folder-main{min-width:180px;flex:1}
.ot-import-folder-name{font-size:13.5px;font-weight:730;display:block;word-break:break-word}
.ot-import-folder-path{font-size:10.5px;color:var(--muted);line-height:1.55;word-break:break-all;margin-top:2px}
.ot-import-fallback{margin:11px 0 12px;display:flex;flex-direction:column;gap:5px}
.ot-import-note{font-size:11px;color:var(--dim);line-height:1.7;margin-top:9px;background:rgba(0,0,0,.14);border:1px solid rgba(120,180,170,.1);border-radius:9px;padding:8px 10px}
.ot-node .ot-node-hint{font-size:9.5px;color:var(--dim);display:inline-flex;align-items:center;gap:3px;white-space:nowrap}
.ot-node:hover .ot-node-hint{color:var(--mint)}
.ot-cost-row.clickable{cursor:pointer;border-radius:8px;padding:6px 5px;transition:background .12s}
.ot-cost-row.clickable:hover{background:rgba(255,255,255,.04)}
.ot-prd-card{margin-top:12px;border:1px solid rgba(166,155,255,.25);border-radius:12px;padding:12px 14px;background:linear-gradient(135deg,rgba(34,30,66,.44),rgba(11,25,34,.45));min-width:0}
.ot-prd-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap}
.ot-prd-title{display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:13px;font-weight:720;color:#e9e6ff}
.ot-prd-title .ot-ic{color:var(--violet)}
.ot-prd-sub{font-size:11px;color:var(--dim);line-height:1.65;margin-top:4px;word-break:break-word}
.ot-prd-md{margin:10px 0 0;padding:15px 19px;border-radius:10px;border:1px solid rgba(120,180,170,.15);background:rgba(2,10,15,.36);color:#d4e7e4;font-family:"PingFang SC","Microsoft YaHei","Segoe UI",sans-serif;font-size:12.5px;line-height:1.85;white-space:normal;word-break:break-word;max-height:430px;overflow:auto}
.ot-prd-doc .ot-md-h{margin:17px 0 7px;color:#f1fffd;font-weight:760;letter-spacing:.01em}
.ot-prd-doc .ot-md-h:first-child{margin-top:0}
.ot-prd-doc .ot-md-h1{font-size:19px;color:#f4f0ff}
.ot-prd-doc .ot-md-h2{font-size:16px;color:#d9f8f1;border-left:3px solid var(--violet);padding-left:9px}
.ot-prd-doc .ot-md-h3{font-size:13.5px;color:#c6f2e9}
.ot-prd-doc .ot-md-h4{font-size:12.5px;color:#b7e5df}
.ot-prd-doc p{margin:5px 0;white-space:pre-wrap}
.ot-prd-doc strong{color:#fff4d6;font-weight:740}
.ot-prd-doc code{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;background:rgba(166,155,255,.12);border:1px solid rgba(166,155,255,.18);border-radius:5px;padding:1px 5px;color:#e7e2ff}
.ot-prd-doc blockquote{margin:8px 0;padding:7px 12px;border-left:3px solid rgba(136,170,255,.5);border-radius:0 8px 8px 0;background:rgba(92,200,255,.05);color:#c6dfea}
.ot-prd-doc blockquote p{margin:2px 0}
.ot-prd-doc ul,.ot-prd-doc ol{margin:6px 0;padding-left:22px}
.ot-prd-doc li{margin:3px 0;padding-left:2px}
.ot-prd-doc li::marker{color:#98e3d3}
.ot-prd-doc hr{border:0;border-top:1px solid var(--line);margin:13px 0}
.ot-prd-feedback{margin-top:10px;display:flex;flex-direction:column;gap:7px}
.ot-prd-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:9px}
.ot-prd-collapsed{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:12px;padding:9px 12px;border:1px solid rgba(166,155,255,.2);border-radius:11px;background:rgba(34,30,66,.28);font-size:11.5px;color:#cfc8ff;line-height:1.6}
.ot-detail-hero{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px}
.ot-detail-hero-main{min-width:0;flex:1}
.ot-detail-name{font-size:17px;font-weight:760;display:flex;align-items:center;gap:7px;flex-wrap:wrap;line-height:1.35}
.ot-detail-role{font-size:11.5px;color:var(--muted);margin-top:2px;line-height:1.6}
.ot-detail-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:10px 0}
.ot-detail-stat{border:1px solid var(--line);border-radius:10px;background:rgba(0,0,0,.17);padding:8px 10px;min-width:0}
.ot-detail-stat .l{font-size:10px;color:var(--dim);letter-spacing:.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ot-detail-stat .v{font-size:15px;font-weight:740;color:#dcefed;margin-top:2px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ot-detail-stat .s{font-size:9.5px;color:var(--dim);margin-top:2px;line-height:1.45}
.ot-detail-note{border-left:3px solid rgba(92,200,255,.55);background:rgba(92,200,255,.055);border-radius:0 9px 9px 0;padding:8px 10px;font-size:11px;line-height:1.7;color:#b8ddec;margin:9px 0}
.ot-detail-note.warn{border-left-color:rgba(255,197,106,.7);background:rgba(255,197,106,.06);color:#ffe0b0}
.ot-detail-section{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:11px 0 7px}
.ot-detail-section-title{font-size:12px;font-weight:700;color:#d7eae7;display:flex;align-items:center;gap:6px}
.ot-detail-runs{display:flex;flex-direction:column;gap:6px;max-height:350px;overflow:auto;padding-right:3px}
.ot-detail-empty{padding:20px 10px;text-align:center;font-size:11.5px;color:var(--dim);border:1px dashed var(--line);border-radius:10px;line-height:1.7}
.ot-detail-run-meta{font-size:10.5px;color:var(--dim);line-height:1.65;margin-top:2px;white-space:normal;word-break:break-word}
.ot-detail-kv{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px;margin-bottom:7px}
.ot-detail-kv>div{min-width:0}
.ot-detail-kv .k{font-size:9px;color:var(--dim);letter-spacing:.04em}
.ot-detail-kv .v{font-size:11px;color:#c6dedb;word-break:break-word;line-height:1.55}
.ot-detail-backfill{display:grid;gap:5px;margin-bottom:6px}
@media(max-width:1180px){.ot-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}.ot-grid-2,.ot-report-layout{grid-template-columns:1fr}.ot-kv-grid{grid-template-columns:1fr}.ot-brand-sub{display:none}}
@media(max-width:820px){.ot-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.ot-shell{height:calc(100vh - 16px);border-radius:13px}.ot-backdrop{padding:8px}.ot-top{padding:11px 13px 8px}.ot-nav{padding:0 9px}.ot-body{padding:12px 12px 18px}.ot-form-grid{grid-template-columns:1fr}.ot-nav-right{display:none}.ot-brand-title{font-size:15px}.ot-project-actions{width:100%}.ot-task-body{padding-left:12px}.ot-detail-grid,.ot-detail-kv{grid-template-columns:repeat(2,minmax(0,1fr))}.ot-prd-md{max-height:260px}.ot-flow{font-size:10px}}
.ot-pagehost{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;overflow:hidden;background:#061116}
[data-platform='darwin'] .ot-pagehost{padding-top:var(--dsh-frame-top-clearance,48px)}
.ot-shell.ot-inline{width:100%;height:100%;max-width:none;border-radius:0;border-top:0;border-left:0;border-right:0;border-bottom:0;box-shadow:none}
.ot-shell.ot-inline .ot-body{padding-bottom:28px}
.ot-side-badge{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:99px;background:#35e2c3;color:#031b1a;font-size:10px;font-weight:800;line-height:1}
`

        // --------------------------------------------------------- root page
        function activeProject(data) {
          if (!data || !Array.isArray(data.projects)) return null
          return data.projects.find(function (p) { return p.id === data.activeProjectId }) || data.projects[0] || null
        }

        // --------------------------------------------------------- entry + root
        function EntryButton() {
          var s = useStore()
          React.useEffect(function () { refresh(true) }, [])
          var working = 0
          if (s.data && Array.isArray(s.data.agents)) working = s.data.agents.filter(function (a) { return a.runtime && a.runtime.status === 'working' }).length
          var open = function () {
            var lay = layoutRef.current
            if (lay && typeof lay.selectPanel === 'function') {
              setStore({ open: false })
              try { lay.selectPanel(PANEL_ID) } catch (e) { setStore({ open: true }) }
            } else {
              setStore({ open: true })
            }
            refresh(true)
          }
          return h('button', {
            type: 'button', className: 'ot-entry-btn', title: '打开 OneTeam 多 Agent 协作指挥台', onClick: open,
            style: {
              display: 'inline-flex', alignItems: 'center', gap: '6px', height: '28px', padding: '0 9px', borderRadius: '8px',
              border: '1px solid rgba(53,226,195,.34)', background: 'rgba(53,226,195,.08)', color: 'var(--dsw-alias-label-primary, #cfe9e4)',
              fontSize: '12px', fontWeight: 620, cursor: 'pointer', lineHeight: 1, whiteSpace: 'nowrap', fontFamily: 'inherit',
            },
          },
            h('span', {
              style: { width: '17px', height: '17px', borderRadius: '5px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'linear-gradient(135deg,#48ecd0,#168f95)', color: '#031b1a', fontSize: '8px', fontWeight: 900, letterSpacing: '-.3px' },
            }, 'OT'),
            h('span', null, 'OneTeam'),
            working > 0 ? h('span', {
              style: { minWidth: '16px', height: '16px', lineHeight: '16px', textAlign: 'center', borderRadius: '99px', background: '#35e2c3', color: '#031b1a', fontSize: '10px', fontWeight: 800, padding: '0 4px' },
            }, String(working)) : null
          )
        }

        function Toast() {
          var s = useStore()
          React.useEffect(function () {
            if (!s.toast) return undefined
            var id = s.toast.id
            var timer = window.setTimeout(function () {
              if (store.toast && store.toast.id === id) setStore({ toast: null })
            }, 4500)
            return function () { window.clearTimeout(timer) }
          }, [s.toast && s.toast.id])
          if (!s.toast) return null
          var kind = s.toast.kind || 'success'
          return h('div', { className: 'ot-toast ' + kind, role: 'status' },
            h(Icon, { name: kind === 'error' ? 'alert' : kind === 'info' ? 'spark' : 'checkCircle', size: 15 }),
            h('span', { style: { flex: 1, wordBreak: 'break-word' } }, s.toast.text),
            h('button', { type: 'button', className: 'ot-toast-close', 'aria-label': '关闭提示', onClick: function () { setStore({ toast: null }) } }, '×')
          )
        }

        function PanelOverlay() {
          var s = useStore()
          if (!s.open) return null
          var portal = ReactDOM && (ReactDOM.createPortal || (ReactDOM.default && ReactDOM.default.createPortal))
          if (typeof portal !== 'function') return null
          return portal(h(Shell, null), document.body)
        }

        // ------------------------------------------------- sidebar + main page
        function SidebarIcon(props) {
          var size = props && props.size ? props.size : 16
          return h('span', {
            'aria-hidden': true,
            style: {
              width: size + 'px', height: size + 'px', borderRadius: Math.max(4, Math.round(size * 0.28)) + 'px',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
              background: 'linear-gradient(135deg,#48ecd0,#168f95)', color: '#031b1a',
              fontSize: Math.max(8, Math.round(size * 0.52)) + 'px', fontWeight: 900, letterSpacing: '-.3px', lineHeight: 1,
            },
          }, 'OT')
        }

        function SidebarTrailing() {
          var s = useStore()
          React.useEffect(function () { refresh(true) }, [])
          var working = 0
          if (s.data && Array.isArray(s.data.agents)) working = s.data.agents.filter(function (a) { return a.runtime && a.runtime.status === 'working' }).length
          if (!working) return null
          return h('span', { className: 'ot-side-badge', 'aria-label': working + ' 个 Agent 正在工作' }, String(working))
        }

        function MainPage() {
          return h(Shell, { page: true })
        }

        function Shell(props) {
          var page = !!(props && props.page)
          var s = useStore()
          React.useEffect(function () {
            var stopped = false
            if (page && store.open) setStore({ open: false })
            refresh(true)
            var timer = window.setInterval(function () { if (!stopped) refresh(true) }, POLL_MS)
            return function () { stopped = true; window.clearInterval(timer) }
          }, [])
          var d = s.data
          var p = activeProject(d)
          var enabled = d ? d.agents.filter(function (a) { return a.enabled !== false }).length : 0
          var taskTotal = p ? p.tasks.length : 0
          var activeTasks = p ? p.tasks.filter(function (t) { return ['running', 'reviewing', 'reworking'].indexOf(t.status) >= 0 }).length : 0
          var close = function () {
            setStore({ open: false, agentDetailId: null })
            if (page) {
              var lay = layoutRef.current
              if (lay && typeof lay.selectPanel === 'function') { try { lay.selectPanel(null) } catch (e) { /* ignore */ } }
            }
          }
          var tabDefs = [
            ['overview', '监管总览', 'grid', null],
            ['tasks', '项目工单', 'layers', taskTotal || null],
            ['team', '团队身份', 'users', enabled || null],
            ['report', '验收与报告', 'file', null],
          ]
          var body
          if (!d) {
            body = h('div', { className: 'ot-page' },
              h('div', { className: 'ot-card' },
                h('div', { className: 'ot-overview-empty' },
                  s.error ? h(Icon, { name: 'alert', size: 30 }) : h(Spinner),
                  h('h3', null, s.error ? '无法连接 OneTeam 宿主服务' : '正在连接 OneTeam 指挥台…'),
                  h('p', null, s.error ? String(s.error) : '正在读取团队身份、项目与成本数据。')
                )
              )
            )
          } else if (s.tab === 'tasks') {
            body = h(TasksTab, { data: d })
          } else if (s.tab === 'team') {
            body = h(TeamTab, { data: d })
          } else if (s.tab === 'report') {
            body = h(ReportTab, { data: d })
          } else {
            body = h(Overview, { data: d })
          }
          var shellNode = h('div', { className: 'ot-shell' + (page ? ' ot-inline' : '') },
                h('div', { className: 'ot-top' },
              h('div', { className: 'ot-brand' },
                h('div', { className: 'ot-logo' }, 'OT'),
                h('div', { style: { minWidth: 0 } },
                  h('div', { className: 'ot-brand-title' }, 'OneTeam 多 Agent 协作指挥台'),
                  h('div', { className: 'ot-brand-sub' }, 'AI 软件公司 · 把专业的事交给专业的 Agent，让每次交付都有验收、有汇报、有账本')
                )
              ),
              h('div', { className: 'ot-top-right' },
                h('span', { className: 'ot-conn ' + (s.connected ? 'on' : 'off'), title: s.error || undefined }, h('i'), s.connected ? '服务在线' : '连接中断'),
                h('button', { type: 'button', className: 'ot-iconbtn', title: '立即刷新', 'aria-label': '刷新', onClick: function () { refresh(false) } }, h(Icon, { name: 'refresh', size: 15 })),
                h('button', { type: 'button', className: 'ot-iconbtn', title: page ? '返回会话' : '关闭指挥台', 'aria-label': page ? '返回会话' : '关闭', onClick: close }, h(Icon, { name: 'close', size: 16 }))
              )
            ),
            h('div', { className: 'ot-nav' },
              tabDefs.map(function (t) {
                return h('button', {
                  key: t[0], type: 'button', className: 'ot-tab' + (s.tab === t[0] ? ' active' : ''), onClick: function () { setStore({ tab: t[0] }) },
                }, h(Icon, { name: t[2], size: 14 }), h('span', null, t[1]), t[3] !== null ? h('span', { className: 'ot-tab-badge' }, String(t[3])) : null)
              }),
              h('div', { className: 'ot-nav-right' },
                p ? h('span', { className: 'ot-nav-pill' }, h('span', { className: 'ot-dot ' + (p.status === 'running' ? 'working' : 'idle'), style: { width: '5px', height: '5px' } }), short(p.name, 22), ' · ', (PROJECT_STATUS[p.status] || [p.status])[0]) : h('span', { className: 'ot-nav-pill' }, '尚未创建项目'),
                h('span', { className: 'ot-nav-pill' }, '描述需求 → 全自动分析并确认 PRD → 自动拆解 · 派单 · 验收 · 终验归档')
              )
            ),
            h('div', { className: 'ot-body' },
              s.error && s.connected ? h('div', { style: { marginBottom: '10px' } }, h('div', { className: 'ot-alert warn' }, h(Icon, { name: 'alert', size: 14 }), h('span', null, '最近一次同步异常：' + s.error))) : null,
              body
            ),
                h(Toast, null),
                s.agentDetailId ? h(AgentDetailModal, { data: d, agentId: s.agentDetailId, onClose: function () { setStore({ agentDetailId: null }) } }) : null
          )
          return page
            ? h(React.Fragment, null, h('style', null, CSS), h('div', { className: 'ot-pagehost' }, shellNode))
            : h(React.Fragment, null, h('style', null, CSS), h('div', { className: 'ot-backdrop' }, shellNode))
        }

        // ------------------------------------------------------------ overview
        function Kpi(props) {
          return h('div', { className: 'ot-kpi tone-' + props.tone },
            h('div', { className: 'ot-kpi-top' },
              h('span', { className: 'ot-kpi-label' }, props.label),
              h('span', { className: 'ot-kpi-ic' }, h(Icon, { name: props.icon, size: 14 }))
            ),
            h('div', { className: 'ot-kpi-val', title: typeof props.value === 'string' ? props.value : undefined }, props.value),
            h('div', { className: 'ot-kpi-sub', title: props.sub }, props.sub)
          )
        }

        function Overview(props) {
          var data = props.data
          var p = activeProject(data)
          var agents = data.agents || []
          var enabled = agents.filter(function (a) { return a.enabled !== false })
          var working = agents.filter(function (a) { return a.runtime && a.runtime.status === 'working' })
          var offline = agents.filter(function (a) { return a.runtime && a.runtime.status === 'offline' })
          var dirs = enabled.filter(function (a) { return a.isDirector })
          var firstDir = dirs.filter(function (a) { return directorRankOf(a) === 1 })[0]
          var backupDir = dirs.filter(function (a) { return directorRankOf(a) === 2 })[0]
          var dirName = function (a) { return !a ? '—' : (a.id === 'codex' ? 'Codex' : (a.id === 'dsh' ? 'DeepSeek' : short(a.name, 8))) }
          var dirSub = dirName(firstDir) + ' 主 / ' + dirName(backupDir) + ' 备'
          var done = p ? p.tasks.filter(function (t) { return t.status === 'completed' }).length : 0
          var total = p ? p.tasks.length : 0
          var totalCost = 0, known = 0, unknown = 0
          agents.forEach(function (a) { totalCost += Number(a.runtime.costUsd || 0); known += Number(a.runtime.knownCostRuns || 0); unknown += Number(a.runtime.unknownCostRuns || 0) })
          var lastEvent = p && p.events.length ? p.events[p.events.length - 1] : null
          return h('div', { className: 'ot-page' },
            h('div', { className: 'ot-kpis' },
              h(Kpi, { label: 'Agent 编队', value: enabled.length, sub: dirSub + ' · ' + (agents.length - enabled.length) + ' 位停用', icon: 'users', tone: 'mint' }),
              h(Kpi, { label: '运行中', value: working.length, sub: working.length ? short(working.map(function (a) { return a.name }).join('、'), 22) + ' 正在工作' : (offline.length ? offline.length + ' 位离线，其余待命' : '全员待命，等待派单'), icon: 'cpu', tone: 'cyan' }),
              h(Kpi, { label: '当前项目工单', value: p ? done + '/' + total : '—', sub: p ? short(p.name, 24) + ' · ' + (PROJECT_STATUS[p.status] || [p.status])[0] : '尚未创建项目', icon: 'layers', tone: 'violet' }),
              h(Kpi, { label: '协作事件', value: p ? p.events.length : '—', sub: lastEvent ? '最近：' + short(lastEvent.title, 22) : '委派 · 回报 · 验收 · 成本', icon: 'send', tone: 'pink' }),
              h(Kpi, { label: '累计已采集花费', value: usd(totalCost), sub: '已采集 ' + known + ' 次 · 待采集 ' + unknown + ' 次', icon: 'coin', tone: 'amber' })
            ),
            h('div', { className: 'ot-grid-2' },
              h(NetworkCard, { data: data }),
              h(TimelineCard, { data: data, project: p })
            ),
            h('div', { className: 'ot-grid-2' },
              h(ActiveWorkCard, { data: data, project: p }),
              h(CostCard, { data: data, project: p })
            )
          )
        }

        function NetworkCard(props) {
          var data = props.data
          var agents = (data.agents || []).slice().sort(function (a, b) {
            var da = a.isDirector ? 1 : 0, db = b.isDirector ? 1 : 0
            if (da !== db) return da - db
            if (da) {
              var ra = directorRankOf(a), rb = directorRankOf(b)
              if (ra !== rb) return ra - rb
            }
            var order = ['pm', 'codebuddy', 'doubao', 'codex', 'dsh']
            return order.indexOf(a.id) - order.indexOf(b.id)
          })
          var steps = ['选择/新建项目并描述需求', '全自动分析并确认 PRD', '总监自动拆解 · Codex 优先 / DeepSeek 兜底', '团队自动执行 · 复杂任务总监攻坚', '逐单自动验收 → 自动终验归档']
          return h('div', { className: 'ot-card' },
            h('div', { className: 'ot-card-head' },
              h('div', null,
                h('div', { className: 'ot-card-title' }, h('span', { className: 'ot-ic' }, h(Icon, { name: 'users', size: 15 })), 'Agent 网络 / 当前编队'),
                h('div', { className: 'ot-card-sub' }, '按擅长领域分工 · 点击成员查看调用、耗时与花费明细')
              ),
              h('div', { className: 'ot-card-side' }, h(Pill, { tone: 'muted' }, agents.length + ' 个 Agent'))
            ),
            h('div', { className: 'ot-net-grid' },
              agents.map(function (a) {
                var rt = a.runtime || {}
                var st = rt.status || 'offline'
                var stText = st === 'working' ? ('正在执行：' + ((rt.currentTasks && rt.currentTasks[0]) || '任务')) : st === 'offline' ? '离线 · 暂不可派单' : '待命中 · 等待委派'
                if (rt.coolingDown && st !== 'working') stText = '暂时冷却 · 后续阶段自动切换总监'
                return h('button', {
                  key: a.id, type: 'button',
                  className: 'ot-node' + (a.isDirector ? ' is-director' : '') + (directorRankOf(a) === 1 ? ' is-first-director' : '') + (st === 'working' ? ' is-working' : '') + (st === 'offline' || a.enabled === false ? ' is-offline' : ''),
                  title: '查看 ' + a.name + ' 的调用、耗时与花费明细', onClick: function () { setStore({ agentDetailId: a.id }) },
                },
                  h('div', { className: 'ot-node-head' },
                    h('div', { className: 'ot-avatar', style: avatarStyle(a.id) }, initials(a.name)),
                    h('div', { style: { minWidth: 0, flex: 1 } },
                      h('div', { className: 'ot-node-nameline' },
                        h('span', { className: 'ot-node-name' }, a.name),
                        h(DirectorPill, { agent: a }),
                        a.isProductManager ? h(Pill, { tone: 'violet' }, '产品经理') : null,
                        a.enabled === false ? h(Pill, { tone: 'muted' }, '已停用') : null
                      ),
                      h('div', { className: 'ot-node-role' }, a.title + (a.department ? ' · ' + a.department : ''))
                    )
                  ),
                  h('div', { className: 'ot-node-body' },
                    h('div', { className: 'ot-node-status' }, h('i', { className: 'ot-dot ' + st }), h('span', { title: stText }, stText))
                  ),
                  h('div', { className: 'ot-node-foot' },
                    h('span', null, '花费 ', h('b', null, usd(rt.costUsd))),
                    h('span', null, (rt.completedTasks || 0) + ' 单已验收 · ' + (rt.runs || 0) + ' 次运行'),
                    h('span', { className: 'ot-node-hint' }, '明细 ', h(Icon, { name: 'arrowRight', size: 10 }))
                  )
                )
              })
            ),
            h('div', { className: 'ot-flow' },
              steps.map(function (s, i) {
                return h(React.Fragment, { key: s },
                  h('span', { className: 'ot-flow-step' }, h('span', { className: 'ot-flow-num' }, String(i + 1)), s),
                  i < steps.length - 1 ? h('span', { className: 'ot-flow-arrow' }, h(Icon, { name: 'arrowRight', size: 11 })) : null
                )
              })
            )
          )
        }

        function TimelineCard(props) {
          var p = props.project
          var fs = React.useState('all')
          var filter = fs[0], setFilter = fs[1]
          var ss = React.useState(null)
          var selId = ss[0], setSelId = ss[1]
          React.useEffect(function () { setSelId(null); setFilter('all') }, [p && p.id])
          if (!p) {
            return h('div', { className: 'ot-card' },
              h('div', { className: 'ot-card-head' }, h('div', null, h('div', { className: 'ot-card-title' }, h('span', { className: 'ot-ic' }, h(Icon, { name: 'send', size: 15 })), '跨 Agent 协作'), h('div', { className: 'ot-card-sub' }, '委派、汇报、验收与成本流水'))),
              h('div', { className: 'ot-empty' }, h('span', { className: 'ot-empty-ic' }, h(Icon, { name: 'inbox', size: 28 })), h('b', null, '还没有协作记录'), h('span', null, '到「项目工单」新建项目，让总监拆解并启动第一单。'))
            )
          }
          var all = p.events.slice().reverse()
          var counts = { all: all.length }
          EVENT_FILTERS.forEach(function (f) { if (f[0] !== 'all') counts[f[0]] = all.filter(function (e) { return e.type === f[0] }).length })
          var list = filter === 'all' ? all : all.filter(function (e) { return e.type === filter })
          var selected = selId ? all.find(function (e) { return e.id === selId }) : null
          var typeLabel = {}
          EVENT_FILTERS.forEach(function (f) { typeLabel[f[0]] = f[1] })
          return h('div', { className: 'ot-card' },
            h('div', { className: 'ot-card-head' },
              h('div', null,
                h('div', { className: 'ot-card-title' }, h('span', { className: 'ot-ic' }, h(Icon, { name: 'send', size: 15 })), '跨 Agent 协作'),
                h('div', { className: 'ot-card-sub' }, p.events.length + ' 条记录 · 1 条项目泳道 · 点击事件查看详情')
              ),
              h('div', { className: 'ot-card-side' }, h(Icon, { name: 'clock', size: 12 }), '实时')
            ),
            h('div', { className: 'ot-filters' },
              EVENT_FILTERS.map(function (f) {
                return h('button', { key: f[0], type: 'button', className: 'ot-chip-btn' + (filter === f[0] ? ' active' : ''), onClick: function () { setFilter(f[0]) } }, f[1] + ' ' + (counts[f[0]] || 0))
              })
            ),
            list.length ? h('div', { className: 'ot-events' },
              list.map(function (e) {
                var tone = e.type === 'system' && e.level === 'error' ? 'err' : (EVENT_TONE[e.type] || 'muted')
                return h('div', { key: e.id, className: 'ot-event' + (selId === e.id ? ' selected' : ''), onClick: function () { setSelId(selId === e.id ? null : e.id) } },
                  h('div', { className: 'ot-event-time' }, timeStr(e.at)),
                  h('div', { className: 'ot-event-main' },
                    h('div', { className: 'ot-event-title' }, h('span', { className: 'ot-event-tag ' + tone }, typeLabel[e.type] || '事件'), h('span', null, e.title)),
                    e.detail ? h('div', { className: 'ot-event-detail' }, e.detail.replace(/\s+/g, ' ')) : null
                  )
                )
              })
            ) : h('div', { className: 'ot-empty' }, h('span', { className: 'ot-empty-ic' }, h(Icon, { name: 'inbox', size: 26 })), h('span', null, '该分类下暂无记录')),
            selected ? h('div', { className: 'ot-event-full' },
              h('div', { style: { color: '#d7ebe8', fontWeight: 650, marginBottom: '3px' } }, dateTimeStr(selected.at) + ' · ' + selected.title),
              selected.agentId ? h('div', { style: { color: '#8bb3b0', marginBottom: '3px' } }, '相关 Agent：' + agentName(props.data || { agents: [] }, selected.agentId)) : null,
              selected.detail || '（无补充说明）'
            ) : null
          )
        }

        function ActiveWorkCard(props) {
          var p = props.project
          var order = { running: 0, reviewing: 1, reworking: 2, pending: 3, blocked: 4, failed: 5, completed: 6, cancelled: 7 }
          var tasks = p ? p.tasks.slice().sort(function (a, b) { return (order[a.status] === undefined ? 9 : order[a.status]) - (order[b.status] === undefined ? 9 : order[b.status]) || (a.order || 0) - (b.order || 0) }).slice(0, 6) : []
          return h('div', { className: 'ot-card' },
            h('div', { className: 'ot-card-head' },
              h('div', null,
                h('div', { className: 'ot-card-title' }, h('span', { className: 'ot-ic' }, h(Icon, { name: 'layers', size: 15 })), '工单看板'),
                h('div', { className: 'ot-card-sub' }, p ? '当前项目：' + p.name + ' · 按执行状态排序' : '当前没有项目')
              ),
              p ? h('button', { type: 'button', className: 'ot-btn link sm', onClick: function () { setStore({ tab: 'tasks' }) } }, '进入工单', h(Icon, { name: 'arrowRight', size: 12 })) : null
            ),
            p && p.tasks.length ? h('div', { className: 'ot-mini-list' },
              tasks.map(function (t, i) {
                var st = TASK_STATUS[t.status] || [t.status, 'muted']
                var aid = t.agentId || t.plannedAgentId || null
                return h('div', { key: t.id, className: 'ot-mini-task', onClick: function () { setStore({ tab: 'tasks' }) } },
                  h('span', { className: 'ot-mini-idx' }, String((Number(t.order) || 0) + 1).padStart(2, '0')),
                  h('div', { className: 'ot-mini-main' },
                    h('div', { className: 'ot-mini-title' }, t.title),
                    h('div', { className: 'ot-mini-sub' },
                      h('span', null, '负责人 ' + agentName(props.data || { agents: [] }, aid)),
                      h('span', null, '·'),
                      h('span', null, t.complex ? '复杂攻坚 · 总监可亲自参与' : (t.assignee === 'auto' ? '专长自动路由' : '指定委派')),
                      t.dependsOn && t.dependsOn.length ? h('span', null, '· 前置 ' + t.dependsOn.length + ' 单') : null,
                      t.reworkCount ? h('span', null, '· 返工 ' + t.reworkCount + ' 次') : null
                    )
                  ),
                  h('div', { className: 'ot-mini-right' }, h(Pill, { tone: st[1] }, st[0]))
                )
              })
            ) : h('div', { className: 'ot-empty' },
              h('span', { className: 'ot-empty-ic' }, h(Icon, { name: 'inbox', size: 27 })),
              h('b', null, p ? '还没有工单' : '还没有项目'),
              h('span', null, p ? '让总监拆解目标，或手工添加工单。' : '新建项目，把目标交给 AI 公司。'),
              h('button', { type: 'button', className: 'ot-btn sm primary', onClick: function () { setStore({ tab: 'tasks' }) } }, h(Icon, { name: 'plus', size: 12 }), p ? '去派单' : '去新建项目')
            )
          )
        }

        function CostCard(props) {
          var data = props.data
          var p = props.project
          var agents = data.agents || []
          var maxCost = 0, total = 0, known = 0, unknown = 0
          agents.forEach(function (a) {
            var c = Number(a.runtime.costUsd || 0)
            if (c > maxCost) maxCost = c
            total += c
            known += Number(a.runtime.knownCostRuns || 0)
            unknown += Number(a.runtime.unknownCostRuns || 0)
          })
          return h('div', { className: 'ot-card' },
            h('div', { className: 'ot-card-head' },
              h('div', null,
                h('div', { className: 'ot-card-title' }, h('span', { className: 'ot-ic' }, h(Icon, { name: 'coin', size: 15 })), '花费与预算'),
                h('div', { className: 'ot-card-sub' }, '按 Agent 汇总 · 只统计真实上报，不把未采集当作免费')
              ),
              h('div', { className: 'ot-card-side' }, h('span', { style: { fontSize: '17px', fontWeight: 760, color: '#ffe0a8' } }, usd(total)))
            ),
            agents.map(function (a) {
              var c = Number(a.runtime.costUsd || 0)
              var pct = maxCost > 0 ? Math.max(2, Math.round((c / maxCost) * 100)) : 0
              var rt = a.runtime || {}
              return h('div', { key: a.id, className: 'ot-cost-row clickable', role: 'button', tabIndex: 0, title: a.name + ' · 输入 ' + fmtTokens(rt.inputTokens) + ' / 输出 ' + fmtTokens(rt.outputTokens) + ' tokens · 点击查看调用与花费明细', onClick: function () { setStore({ agentDetailId: a.id }) }, onKeyDown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStore({ agentDetailId: a.id }) } } },
                h('span', { className: 'ot-cost-dot', style: avatarStyle(a.id) }),
                h('span', { className: 'ot-cost-name' }, a.name),
                h('div', { className: 'ot-cost-bar' }, h('i', { style: { width: pct + '%' } })),
                h('span', { className: 'ot-cost-val' }, rt.unknownCostRuns > 0 && (!rt.knownCostRuns || rt.knownCostRuns === 0) ? '待采集' : usd(c))
              )
            }),
            h('div', { className: 'ot-cost-meta' },
              '已上报运行 ' + known + ' 次' + (unknown > 0 ? '，另有 ' + unknown + ' 次未返回费用（标为待采集，不计入已采集花费）' : '') + '。'
            ),
            p && p.budgetUsd ? h('div', { style: { marginTop: '10px' } },
              h('div', { className: 'ot-inline', style: { justifyContent: 'space-between', fontSize: '11px', color: 'var(--muted)' } },
                h('span', null, '项目预算 · ' + short(p.name, 20)),
                h('span', { className: 'ot-mono' }, usd(p.usage.costUsd) + ' / ' + usd(p.budgetUsd))
              ),
              h('div', { style: { marginTop: '5px' } },
                h('div', { className: 'ot-progress ' + (p.usage.budgetPct >= 90 ? 'red' : p.usage.budgetPct >= 70 ? 'amber' : '') },
                  h('i', { style: { width: Math.min(100, Number(p.usage.budgetPct || 0)) + '%' } })
                )
              ),
              h('div', { className: 'ot-hint', style: { marginTop: '4px' } }, '已用预算 ' + (p.usage.budgetPct === null ? '—' : p.usage.budgetPct + '%') + '；达到上限会自动暂停项目，等待人工确认。')
            ) : null,
            h('div', { className: 'ot-cost-foot' },
              h(Icon, { name: 'shield', size: 12 }),
              h('span', null, '费用口径：CodeBuddy 取 CLI 上报的 total_cost_usd；Codex 只回填 CLI 上报的 Token，不估算费用；豆包未返回时不估算；DSH / 产品经理从宿主 cost-meter 账本回填。点击任一成员查看可观测的运行明细。')
            )
          )
        }

        // ------------------------------------------------- agent call ledger
        function observabilityNote(a) {
          if (a.provider === 'codex') {
            return 'Codex 为闭源 CLI：OneTeam 记录每次阶段运行（拆解 / 攻坚 / 验收）的次数、耗时、状态与结果，并从 Codex JSONL 事件读取 Token 汇总。当前 Codex CLI 未返回费用字段，故费用如实标为“待采集”，不估算、不强行采集内部调用明细。'
          }
          if (a.provider === 'codebuddy') {
            return 'CodeBuddy 为闭源 CLI：这里展示 OneTeam 记录的每次阶段运行（次数、耗时、状态、结果）以及 CLI 主动上报的汇总费用与 Token。内部逐次模型调用明细不可见，故不强行采集；未上报时标为待采集。'
          }
          if (a.provider === 'doubao') {
            return '豆包为闭源 CLI：OneTeam 只记录可观测的阶段运行次数、耗时、状态与输出，不强行查看其内部调用。豆包未上报 Token / 费用时如实标为“未上报 / 待采集”，不做估算。'
          }
          return 'DeepSeek Harness 为进程内子 Agent：每次' + (a.isProductManager ? '需求分析、' : '') + '拆解 / 执行 / 验收对应一条阶段运行（run）记录；Token 与费用从宿主 cost-meter 账本回填。若账本尚未落账或未找到该子会话，会标为待采集，不按 0 元计入。'
        }

        function AgentDetailModal(props) {
          var data = props.data
          var agentId = props.agentId
          var a = agentById(data, agentId)
          var fs = React.useState('all')
          var filter = fs[0], setFilter = fs[1]
          var es = React.useState(null)
          var expanded = es[0], setExpanded = es[1]
          React.useEffect(function () { setFilter('all'); setExpanded(null) }, [agentId])
          if (!a) return null
          var rt = a.runtime || {}
          var rows = []
          ;(data.projects || []).forEach(function (p) {
            ;(p.runs || []).forEach(function (r) { if (r.agentId === a.id) rows.push({ r: r, p: p }) })
          })
          rows.sort(function (x, y) { return String(y.r.startedAt || '').localeCompare(String(x.r.startedAt || '')) })
          var kindCounts = {}
          rows.forEach(function (x) { kindCounts[x.r.kind] = (kindCounts[x.r.kind] || 0) + 1 })
          var kinds = ['all'].concat(Object.keys(kindCounts).sort(function (k1, k2) {
            return ['requirements', 'plan', 'work', 'review', 'final_review', 'probe'].indexOf(k1) - ['requirements', 'plan', 'work', 'review', 'final_review', 'probe'].indexOf(k2)
          }))
          var shown = filter === 'all' ? rows : rows.filter(function (x) { return x.r.kind === filter })
          var st = rt.status || 'idle'
          var stLabel = st === 'working' ? '工作中' : st === 'offline' ? '不可用' : '待命'
          var stTone = st === 'working' ? 'ok' : st === 'offline' ? 'err' : 'muted'
          var stats = [
            ['累计运行', fmtInt(rt.runs || 0), '含拆解 / 需求 / 执行 / 验收'],
            ['已完成', fmtInt(rt.completedRuns || 0), '另有取消或失败会保留在记录中'],
            ['已采集花费', usd(rt.costUsd || 0), '已知 ' + (rt.knownCostRuns || 0) + ' 次 · 待采集 ' + (rt.unknownCostRuns || 0) + ' 次'],
            ['已验收工单', fmtInt(rt.completedTasks || 0), '由该成员执行并通过验收'],
            ['输入 Tokens', rt.inputTokens === null || rt.inputTokens === undefined ? '未上报' : fmtTokens(rt.inputTokens), '仅汇总已上报的数值'],
            ['输出 Tokens', rt.outputTokens === null || rt.outputTokens === undefined ? '未上报' : fmtTokens(rt.outputTokens), '仅汇总已上报的数值'],
            ['缓存读取', rt.cacheReadTokens ? fmtTokens(rt.cacheReadTokens) : '—', '宿主或 CLI 上报的缓存命中'],
            ['可用状态', stLabel, rt.availabilityDetail || '实时由 OneTeam 探测'],
          ]
          return h(Modal, { title: 'Agent 调用与花费明细', sub: '按 Agent 归档 · 可追溯每次阶段运行的耗时、Token、费用与输出', icon: 'terminal', xl: true, onClose: props.onClose },
            h('div', { className: 'ot-detail-hero' },
              h('div', { className: 'ot-avatar lg', style: avatarStyle(a.id) }, initials(a.name)),
              h('div', { className: 'ot-detail-hero-main' },
                h('div', { className: 'ot-detail-name' },
                  a.name,
                  h(DirectorPill, { agent: a }),
                  a.isProductManager ? h(Pill, { tone: 'violet' }, '产品经理') : null,
                  a.enabled === false ? h(Pill, { tone: 'muted' }, '已停用') : null
                ),
                h('div', { className: 'ot-detail-role' },
                  (a.title || '团队成员') + (a.department ? ' · ' + a.department : '') + ' · 引擎：' + (PROVIDER_LABEL[a.provider] || a.provider) + ' · 模型：' + (a.model ? ((a.provider === 'dsh' && a.llmProvider ? a.llmProvider + ' / ' : '') + a.model) : '自动')
                )
              ),
              a.isDirector ? h(Pill, { tone: 'muted' }, directorRankOf(a) === 1 ? '第一总监 · 仅复杂攻坚时亲自执行' : '备用总监 · 兜底拆解 / 验收 / 终审') : null,
              h(Pill, { tone: stTone, dot: true }, stLabel)
            ),
            h('div', { className: 'ot-detail-grid' },
              stats.map(function (it) {
                return h('div', { key: it[0], className: 'ot-detail-stat', title: it[2] },
                  h('div', { className: 'l' }, it[0]),
                  h('div', { className: 'v' }, it[1]),
                  h('div', { className: 's' }, it[2])
                )
              })
            ),
            h('div', { className: 'ot-detail-note' },
              h('b', { style: { color: '#d9f2ff' } }, '可观测口径：'), observabilityNote(a)
            ),
            rt.currentTasks && rt.currentTasks.length ? h('div', { className: 'ot-detail-note warn' },
              h('b', null, '当前进行中：'), rt.currentTasks.join('、')
            ) : null,
            h('div', { className: 'ot-detail-section' },
              h('div', { className: 'ot-detail-section-title' }, h(Icon, { name: 'terminal', size: 13 }), '阶段运行记录', h('span', { className: 'ot-hint' }, '共 ' + rows.length + ' 次 · 点击单条展开')),
              h('div', { className: 'ot-inline' },
                kinds.map(function (k) {
                  return h('button', { key: k, type: 'button', className: 'ot-chip-btn' + (filter === k ? ' active' : ''), onClick: function () { setFilter(k); setExpanded(null) } },
                    (k === 'all' ? '全部' : (RUN_KIND[k] || k)) + ' ' + (k === 'all' ? rows.length : (kindCounts[k] || 0))
                  )
                })
              )
            ),
            shown.length ? h('div', { className: 'ot-detail-runs' },
              shown.map(function (row) {
                var r = row.r, p = row.p
                var isOpen = expanded === r.id
                var u = r.usage && typeof r.usage === 'object' ? r.usage : null
                var task = r.taskId ? (p.tasks || []).find(function (t) { return t.id === r.taskId }) : null
                var costKnown = u && u.costKnown === true
                var costText = costKnown ? usd(u.costUsd) : '待采集'
                var title = runKindLabel(r) + (task ? ' · ' + short(task.title, 26) : (r.kind === 'plan' ? ' · 项目拆解' : r.kind === 'requirements' ? ' · 产品需求文档' : r.kind === 'final_review' ? ' · 项目终验' : ''))
                var kv = []
                kv.push(['运行 ID', r.id])
                kv.push(['所属项目', p.name || p.id])
                if (r.agentTitle) kv.push(['执行身份', r.agentTitle])
                if (r.meta && r.meta.childId) kv.push(['子会话', r.meta.childId])
                if (r.rawLogPath) kv.push(['原始日志', r.rawLogPath])
                return h('div', { key: r.id, className: 'ot-run' },
                  h('div', { className: 'ot-run-head', role: 'button', tabIndex: 0, 'aria-expanded': isOpen, onClick: function () { setExpanded(isOpen ? null : r.id) }, onKeyDown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpanded(isOpen ? null : r.id) } } },
                    h(Pill, { tone: 'muted' }, runKindLabel(r)),
                    h('span', { className: 'ot-run-title', title: title }, title),
                    h(StatusPill, { kind: 'run', status: r.status }),
                    h('span', { className: 'ot-hint ot-mono', style: { whiteSpace: 'nowrap' } }, duration(r)),
                    h('span', { className: 'ot-pill ' + (costKnown ? 'amber' : 'muted') }, costText),
                    h('span', { className: 'ot-chevron', style: { color: 'var(--dim)', display: 'inline-flex' } }, h(Icon, { name: 'chevron', size: 12 }))
                  ),
                  isOpen ? h('div', { className: 'ot-run-body' },
                    h('div', { className: 'ot-detail-run-meta' }, dateTimeStr(r.startedAt) + ' → ' + (r.endedAt ? dateTimeStr(r.endedAt) : '进行中') + ' · ' + (row.p.name || '') + (task ? ' · 工单：' + task.title : '')),
                    r.error ? h('div', { className: 'ot-alert', style: { margin: '7px 0' } }, h(Icon, { name: 'alert', size: 13 }), h('span', null, r.error)) : null,
                    h('div', { className: 'ot-detail-kv', style: { marginTop: '7px' } },
                      kv.map(function (it) { return h('div', { key: it[0] }, h('div', { className: 'k' }, it[0]), h('div', { className: 'v' }, String(it[1]))) })
                    ),
                    h('div', { className: 'ot-detail-kv' },
                      h('div', null, h('div', { className: 'k' }, '输入 Tokens'), h('div', { className: 'v' }, fmtTokens(u ? u.inputTokens : null))),
                      h('div', null, h('div', { className: 'k' }, '输出 Tokens'), h('div', { className: 'v' }, fmtTokens(u ? u.outputTokens : null))),
                      h('div', null, h('div', { className: 'k' }, '缓存读取'), h('div', { className: 'v' }, fmtTokens(u ? u.cacheReadTokens : null))),
                      h('div', null, h('div', { className: 'k' }, '费用口径'), h('div', { className: 'v' }, costText))
                    ),
                    u && (u.source || u.note) ? h('div', { className: 'ot-detail-run-meta' },
                      '计量来源：' + (u.source || '—') + (u.note ? ' · ' + u.note : '')
                    ) : null,
                    r.status === 'running' ? h('div', { className: 'ot-detail-run-meta', style: { color: '#8ecff0' } }, '运行中，费用与 Token 可能尚未落账…') : null,
                    r.promptPreview ? h('div', { className: 'ot-hint', style: { marginBottom: '6px', wordBreak: 'break-word' } }, '提示词预览：' + short(String(r.promptPreview).replace(/\s+/g, ' '), 240)) : null,
                    r.output ? h('pre', { className: 'ot-run-pre' }, r.output) : h('div', { className: 'ot-hint' }, r.status === 'running' ? '运行中，暂无输出…' : '没有捕获到文本输出。')
                  ) : null
                )
              })
            ) : h('div', { className: 'ot-detail-empty' },
              '还没有 ' + a.name + ' 的运行记录。' + (a.isProductManager ? '新建项目后，让产品经理做一次需求分析即可在此看到调用明细。' : '创建项目并委派工作后，每次调用都会归档在这里。')
            ),
            h('div', { className: 'ot-hint', style: { marginTop: '8px', lineHeight: 1.6 } },
              '说明：这里的一“次”指 OneTeam 记录的一个阶段运行（如一次需求分析、一次执行或一次验收）；同一阶段内部若由 CLI 自行多轮调用，其逐次细目归属闭源实现，不在此强行展示。'
            )
          )
        }

        // ------------------------------------------------- product requirements
        function inlineMd(text, key) {
          var src = String(text || '')
          var re = /\*\*([^*]+)\*\*|`([^`]+)`/g
          var out = []
          var last = 0
          var m
          var i = 0
          while ((m = re.exec(src))) {
            if (m.index > last) out.push(src.slice(last, m.index))
            if (m[1] !== undefined) out.push(h('strong', { key: key + '-b' + (i++) }, m[1]))
            else out.push(h('code', { key: key + '-c' + (i++) }, m[2]))
            last = re.lastIndex
          }
          if (last < src.length) out.push(src.slice(last))
          return out.length ? out : [src]
        }
        function MarkdownDoc(props) {
          var src = String(props.text || '').replace(/^\uFEFF/, '').replace(/^<!--\s*oneteam:prd\s*-->\s*\r?\n?/, '').replace(/\r\n?/g, '\n').trim()
          var blocks = []
          var list = []
          var listKind = null
          var quotes = []
          var key = 0
          function flushList() {
            if (!list.length) return
            blocks.push(h(listKind, { key: 'l' + (key++) }, list.splice(0)))
            listKind = null
          }
          function flushQuotes() {
            if (!quotes.length) return
            var q = quotes.splice(0)
            blocks.push(h('blockquote', { key: 'q' + (key++) }, q.map(function (line, j) { return h('p', { key: j }, inlineMd(line, 'qi' + j)) })))
          }
          src.split('\n').forEach(function (raw) {
            var line = raw.replace(/\s+$/, '')
            var trim = line.trim()
            var m
            if (!trim) { flushList(); flushQuotes(); return }
            if (/^<!--.*-->$/.test(trim)) return
            if ((m = trim.match(/^(#{1,4})\s+(.+)$/))) {
              flushList(); flushQuotes()
              var lvl = m[1].length
              blocks.push(h('h' + (lvl + 1), { key: 'h' + (key++), className: 'ot-md-h ot-md-h' + lvl }, inlineMd(m[2], 'hi')))
              return
            }
            if (/^(-{3,}|\*{3,})$/.test(trim)) { flushList(); flushQuotes(); blocks.push(h('hr', { key: 'r' + (key++) })); return }
            if ((m = line.match(/^\s*>\s?(.*)$/))) { flushList(); quotes.push(m[1]); return }
            flushQuotes()
            if ((m = line.match(/^\s*[-*]\s+(.+)$/))) {
              if (listKind && listKind !== 'ul') flushList()
              listKind = 'ul'
              list.push(h('li', { key: 'li' + (key++) }, inlineMd(m[1], 'li')))
              return
            }
            if ((m = line.match(/^\s*\d+[.)]\s+(.+)$/))) {
              if (listKind && listKind !== 'ol') flushList()
              listKind = 'ol'
              list.push(h('li', { key: 'li' + (key++) }, inlineMd(m[1], 'li')))
              return
            }
            flushList()
            blocks.push(h('p', { key: 'p' + (key++) }, inlineMd(line, 'p')))
          })
          flushList(); flushQuotes()
          return h('div', { className: 'ot-prd-md ot-prd-doc' }, blocks.length ? blocks : '（PRD 正文尚未归档）')
        }
        function RequirementsPanel(props) {
          var p = props.p
          var data = props.data
          var s = useStore()
          var req = p.requirements || null
          var fds = React.useState('')
          var feedback = fds[0], setFeedback = fds[1]
          var ofs = React.useState(false)
          var showFeedback = ofs[0], setShowFeedback = ofs[1]
          var ods = React.useState(true)
          var showDoc = ods[0], setShowDoc = ods[1]
          function busyOf(k) { return !!(s.busy && s.busy[k]) }
          var busyAnalyze = busyOf('requirements-analyze')
          var busyCancel = busyOf('requirements-cancel')
          var busyConfirm = busyOf('requirements-confirm')
          var status = req ? req.status : null
          var running = status === 'running' || busyAnalyze
          var hasDoc = !!(req && req.data && typeof req.data === 'object')
          var stale = !!(req && req.stale)
          var confirmed = !!(req && req.confirmedAt)
          var ready = status === 'done' && hasDoc && confirmed && !stale
          var autoDelivery = p.autoRun !== false
          var editableProject = p.status === 'draft' && !(p.tasks && p.tasks.length) && !(p.runtime && (p.runtime.planning || p.runtime.finalizing))
          var pm = (data.agents || []).find(function (a) { return a.isProductManager }) || (req && req.authorId ? agentById(data, req.authorId) : null)
          var pmName = (req && req.authorName) || (pm && pm.name) || '产品经理'
          var pmDisabled = !!(pm && pm.enabled === false)
          var version = (req && req.version) || 0
          function analyze(withFeedback) {
            var payload = { projectId: p.id }
            var text = String(feedback || '').trim()
            if (withFeedback && text) payload.feedback = text
            var key = 'requirements-analyze'
            var okText = hasDoc
              ? (autoDelivery ? '产品经理已生成新版 PRD，全自动交付继续推进' : '产品经理已生成新版 PRD，请客户确认')
              : (autoDelivery ? '需求分析完成，全自动交付开始推进' : '产品经理已完成需求分析，请查阅并确认 PRD')
            act(key, 'analyzeRequirements', payload, okText).then(function (r) {
              if (r) { setFeedback(''); setShowFeedback(false); setShowDoc(true) }
            })
          }
          function confirmDoc() {
            act('requirements-confirm', 'confirmRequirements', { projectId: p.id }, 'PRD 已确认，项目总监现在可以拆解工单')
          }
          function cancelDoc() {
            act('requirements-cancel', 'cancelRequirements', { projectId: p.id }, '已停止需求分析')
          }
          function toggleFeedback() { setShowFeedback(!showFeedback) }
          var head = h('div', { className: 'ot-prd-head' },
            h('div', null,
              h('div', { className: 'ot-prd-title' },
                h('span', { className: 'ot-ic' }, h(Icon, { name: 'file', size: 14 })),
                hasDoc ? (req.data.title || '产品需求文档') : '产品需求对接 · PRD',
                hasDoc ? h(Pill, { tone: 'violet' }, 'PRD v' + version) : null,
                ready ? h(Pill, { tone: 'ok' }, autoDelivery && req.confirmedBy === 'auto' ? '全自动确认' : '客户已确认') : stale ? h(Pill, { tone: 'err' }, '需重新分析') : running ? h(Pill, { tone: 'amber' }, hasDoc ? '正在修订' : '产品经理分析中') : status === 'failed' ? h(Pill, { tone: 'err' }, '分析失败') : status === 'cancelled' ? h(Pill, { tone: 'muted' }, '已停止') : hasDoc ? h(Pill, { tone: 'amber' }, autoDelivery ? '即将自动确认' : '待客户确认') : h(Pill, { tone: 'muted' }, '待分析')
              ),
              h('div', { className: 'ot-prd-sub' },
                '产品经理：' + pmName + (pm && pm.title ? '（' + pm.title + '）' : '')
                + (hasDoc ? ' · 更新于 ' + dateTimeStr(req.updatedAt || req.finishedAt || req.startedAt) : '')
                + (confirmed ? ' · ' + (autoDelivery && req.confirmedBy === 'auto' ? '全自动确认于 ' : '确认于 ') + dateTimeStr(req.confirmedAt) : '')
                + (hasDoc && Array.isArray(req.data.functionalRequirements) ? ' · ' + req.data.functionalRequirements.length + ' 条功能需求' : '')
              )
            ),
            hasDoc && !running ? h('button', { type: 'button', className: 'ot-btn ghost sm', onClick: function () { setShowDoc(!showDoc) } }, h(Icon, { name: 'chevron', size: 12 }), showDoc ? '收起全文' : '展开全文') : null
          )
          var statusBlock = null
          if (running) {
            statusBlock = h('div', { className: 'ot-detail-note warn', style: { display: 'flex', alignItems: 'flex-start', gap: '9px' } },
              h('span', { style: { marginTop: '2px' } }, h(Spinner)),
              h('div', { style: { flex: 1, minWidth: 0 } },
                h('div', { style: { fontWeight: 700, color: '#ffe2b3' } }, hasDoc && version ? '产品经理正在根据客户补充修订 PRD（已保留 v' + version + '，修订完成后生成新版）…' : '产品经理正在做需求澄清与 PRD 撰写…'),
                h('div', { style: { marginTop: '3px', opacity: 0.9 } }, autoDelivery
                  ? '通常需要 1–3 分钟。你可以离开页面，进度会自动刷新；分析完成后会自动确认 PRD，并继续拆解、派单、逐单验收与终验，无需手动点击。'
                  : '通常需要 1–3 分钟。你可以离开页面，进度会自动刷新；分析完成前不允许总监拆解。' + (editableProject ? '' : ' 当前只剩收尾，请稍候。'))
              ),
              editableProject ? h('button', { type: 'button', className: 'ot-btn sm', disabled: busyCancel, onClick: cancelDoc }, busyCancel ? h(Spinner) : h(Icon, { name: 'xCircle', size: 12 }), busyCancel ? '停止中…' : '停止分析') : null
            )
          } else if (status === 'failed' || status === 'cancelled') {
            statusBlock = h('div', { style: { marginTop: '9px' } },
              h('div', { className: 'ot-alert' }, h(Icon, { name: 'alert', size: 13 }), h('span', null,
                (status === 'cancelled' ? '需求分析已停止。' : '需求分析未完成：') + (req.error || '未知原因')
                + (hasDoc ? ' 上一版 PRD v' + version + ' 仍然保留，可直接查看或重新分析。' : '')
              ))
            )
          } else if (stale) {
            statusBlock = h('div', { className: 'ot-detail-note warn', style: { marginTop: '9px' } },
              h('b', null, '需求已变更：'), '客户原始需求在 PRD v' + version + ' 生成后发生了变化，当前版已过期。请让产品经理根据下方补充（或最新原始需求）重新分析；在新版 PRD 经客户确认前，总监不能拆单。'
            )
          } else if (ready) {
            statusBlock = h('div', { className: 'ot-detail-note', style: { marginTop: '9px', borderLeftColor: 'rgba(53,226,195,.7)', background: 'rgba(53,226,195,.055)', color: '#b9f1e7' } },
              h(Icon, { name: 'checkCircle', size: 12 }), autoDelivery
                ? ' PRD v' + version + ' 已自动确认，全自动交付正在推进：自动拆解工单 → 自动派单 → 逐单验收 → 终验归档，无需手动点击。如需逐步确认，请在「项目设置」关闭全自动交付。'
                : ' 客户已确认 PRD v' + version + '。项目总监可据此拆解为可验收工单；若客户还要调整，可在下方补充需求生成新版（会重新进入待确认）。'
            )
          } else if (hasDoc) {
            statusBlock = h('div', { className: 'ot-detail-note warn', style: { marginTop: '9px' } },
              autoDelivery
                ? h(React.Fragment, null, h('b', null, '正在自动确认：'), ' PRD v' + version + ' 已生成，全自动交付将自动确认并进入拆解、执行与验收，无需手动点击。需要调整可在下方补充反馈，产品经理会生成新版。')
                : h(React.Fragment, null, h('b', null, '请客户确认：'), '请先核对产品经理整理的 PRD（黄金圈、范围、用户故事、FR 编号与验收标准）。确认无误后点击“确认 PRD，交给总监”；需要调整请在下方补充反馈，产品经理会生成新版。')
            )
          } else {
            statusBlock = h('div', { className: 'ot-detail-note', style: { marginTop: '9px' } },
              autoDelivery
                ? '你只需要像客户一样说清业务目标，不必写技术方案。产品经理会把原始需求转化为专业 PRD，随后全自动交付会自动确认、拆解工单、派单执行、逐单验收并终验归档。可在「项目设置」关闭全自动交付，改为每步由你确认。'
                : '你只需要像客户一样说清业务目标，不必写技术方案。产品经理会把原始需求转化为专业 PRD（产品目标、用户、功能需求、范围、验收标准与待澄清问题），经你确认后再交给项目总监拆单与团队实施。'
            )
          }
          var docBlock = hasDoc && (showDoc || running || !ready) ? h(MarkdownDoc, { text: req.markdown || '' }) : null
          var feedbackBlock = null
          if (!running && editableProject) {
            if (stale) {
              feedbackBlock = h('div', { className: 'ot-prd-feedback' },
                h('textarea', { className: 'ot-input', rows: 3, value: feedback, placeholder: '请写下客户对需求的补充或修改（例如：必须支持导出、优先做移动端、去掉某功能…）。留空则按最新原始需求重新分析。', onChange: function (e) { setFeedback(e.target.value) } }),
                h('div', { className: 'ot-prd-actions' },
                  h('button', { type: 'button', className: 'ot-btn primary sm', disabled: busyAnalyze, onClick: function () { analyze(true) } }, busyAnalyze ? h(Spinner) : h(Icon, { name: 'refresh', size: 12 }), busyAnalyze ? '产品经理分析中…' : '请产品经理按最新反馈重新分析')
                )
              )
            } else if (showFeedback) {
              feedbackBlock = h('div', { className: 'ot-prd-feedback' },
                h('textarea', { className: 'ot-input', rows: 3, value: feedback, placeholder: hasDoc ? '用客户口吻补充或修改需求，例如：新增按状态筛选；报表要能导出 CSV；上线时间提前到月底…' : '请写下客户的要求（必填）', onChange: function (e) { setFeedback(e.target.value) } }),
                h('div', { className: 'ot-prd-actions' },
                  h('button', { type: 'button', className: 'ot-btn ' + (hasDoc ? 'primary' : 'primary') + ' sm', disabled: busyAnalyze || !String(feedback || '').trim(), title: !String(feedback || '').trim() ? '请先输入客户补充' : '', onClick: function () { analyze(true) } },
                    busyAnalyze ? h(Spinner) : h(Icon, { name: 'send', size: 12 }), busyAnalyze ? '产品经理分析中…' : (hasDoc ? '提交反馈并生成新版 PRD' : '提交给产品经理分析')),
                  h('button', { type: 'button', className: 'ot-btn ghost sm', onClick: toggleFeedback }, '取消')
                )
              )
            }
          }
          var actions = []
          if (!running && editableProject) {
            if (!hasDoc && !stale) {
              if (!autoDelivery || status === 'failed' || status === 'cancelled') {
                actions.push(h('button', { key: 'analyze', type: 'button', className: 'ot-btn primary sm', disabled: busyAnalyze || pmDisabled, onClick: function () { analyze(false) } },
                  busyAnalyze ? h(Spinner) : h(Icon, { name: 'spark', size: 12 }), busyAnalyze ? '产品经理分析中…' : (autoDelivery ? '重试全自动交付' : (status === 'failed' || status === 'cancelled' ? '重新让产品经理分析需求' : '让产品经理分析需求，生成 PRD'))
                ))
              }
            } else if (hasDoc && !stale) {
              if (!confirmed && !autoDelivery) {
                actions.push(h('button', { key: 'confirm', type: 'button', className: 'ot-btn primary sm', disabled: busyConfirm || busyAnalyze, onClick: confirmDoc },
                  busyConfirm ? h(Spinner) : h(Icon, { name: 'checkCircle', size: 12 }), busyConfirm ? '确认中…' : '确认 PRD，交给总监拆解'
                ))
              }
              actions.push(h('button', { key: 'feedback', type: 'button', className: 'ot-btn sm', disabled: busyAnalyze, onClick: toggleFeedback },
                h(Icon, { name: 'edit', size: 12 }), showFeedback ? '收起补充框' : (confirmed ? '客户补充需求（生成新版）' : '补充 / 修改需求')
              ))
              if (pmDisabled) actions.push(h('span', { key: 'pmoff', className: 'ot-hint' }, '产品经理已停用；如需分析，请到「团队身份」启用。'))
            }
          }
          if (autoDelivery && !running && editableProject && !stale && status !== 'failed' && status !== 'cancelled') {
            actions.push(h('span', { key: 'autohint', className: 'ot-hint', style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, h(Spinner), ' 全自动交付进行中：会自动确认 PRD，并继续拆解、派单、验收与终验，无需手动点击。'))
          }
          if (running && !editableProject) {
            actions.push(h('span', { key: 'runwait', className: 'ot-hint' }, h(Spinner), ' 需求分析运行中，完成后会自动刷新…'))
          }
          if (!editableProject && !ready && !running) {
            actions.push(h('span', { key: 'note', className: 'ot-hint' }, 'PRD 只能在项目草稿且尚无工单时生成 / 修订；如需变更，请先以草稿状态重新分析并确认。'))
          }
          if (status === 'failed' || status === 'cancelled') {
            if (!showFeedback && hasDoc) actions.push(h('span', { key: 'hint', className: 'ot-hint' }, '可直接重新分析，或补充客户反馈后再试。'))
          }
          if (status === 'failed' && editableProject && !showFeedback) {
            actions.push(h('button', { key: 'addfb', type: 'button', className: 'ot-btn ghost sm', onClick: toggleFeedback }, h(Icon, { name: 'edit', size: 12 }), '补充客户反馈后重试'))
          }
          return h('div', { className: 'ot-prd-card' },
            head,
            statusBlock,
            docBlock,
            feedbackBlock,
            actions.length ? h('div', { className: 'ot-prd-actions' }, actions) : null,
            hasDoc && Array.isArray(req.feedbackHistory) && req.feedbackHistory.length && showDoc ? h('div', { className: 'ot-hint', style: { marginTop: '8px', lineHeight: 1.65 } },
              '客户补充记录：' + req.feedbackHistory.map(function (h) { return '「' + short(h.text, 60) + '」' }).join('；')
            ) : null
          )
        }

        // ------------------------------------------------------- shared forms
        function Field(props) {
          return h('div', { className: 'ot-field' + (props.span ? ' span2' : '') },
            h('label', { className: 'ot-label' }, props.label, props.required ? h('em', null, '*') : null),
            props.children,
            props.hint ? h('div', { className: 'ot-hint' }, props.hint) : null
          )
        }

        function AutoRunToggle(props) {
          return h('label', { className: 'ot-check', style: { gridColumn: '1 / -1', padding: '9px 10px', borderRadius: '9px', background: 'rgba(53,226,195,.055)', border: '1px solid rgba(53,226,195,.18)' } },
            h('input', { type: 'checkbox', checked: !!props.checked, onChange: function (e) { props.onChange(e.target.checked) } }),
            h('span', null,
              h('b', { style: { color: '#b9f1e7' } }, '全自动交付（推荐）'),
              h('div', { className: 'ot-hint', style: { marginTop: '2px' } }, '开启后：需求分析完成会自动确认 PRD → 自动拆单 → 自动派单 → 逐单验收 → 自动终验归档，无需逐阶段点击。模型报错、预算耗尽、返工超限时才会停下等待处理。关闭后可在每个阶段手动确认与启动。')
            )
          )
        }

        function Modal(props) {
          var busy = !!props.busy
          var close = function () { if (!busy) props.onClose() }
          React.useEffect(function () {
            var onKey = function (e) { if (e.key === 'Escape' && !busy) props.onClose() }
            window.addEventListener('keydown', onKey)
            return function () { window.removeEventListener('keydown', onKey) }
          }, [busy])
          return h('div', {
            className: 'ot-modal-backdrop', role: 'presentation',
            onMouseDown: function (e) { if (e.target === e.currentTarget) close() },
          },
            h('div', { className: 'ot-modal' + (props.wide ? ' wide' : '') + (props.xl ? ' xl' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': props.title },
              h('div', { className: 'ot-modal-head' },
                h('div', null,
                  h('div', { className: 'ot-modal-title' }, props.icon ? h(Icon, { name: props.icon, size: 17 }) : null, props.title),
                  props.sub ? h('div', { className: 'ot-modal-sub' }, props.sub) : null
                ),
                h('button', { type: 'button', className: 'ot-iconbtn', 'aria-label': '关闭对话框', onClick: close, disabled: busy }, h(Icon, { name: 'close', size: 16 }))
              ),
              props.children
            )
          )
        }

        function ProjectModal(props) {
          var s = useStore()
          var existing = props.project
          var defaults = (props.data && props.data.defaults) || {}
          var fs = React.useState(function () {
            return {
              name: existing ? existing.name : '',
              customer: existing ? (existing.customer || '') : '',
              goal: existing ? existing.goal : '',
              cwd: existing ? (existing.cwd || '') : (defaults.cwd || ''),
              budget: existing && existing.budgetUsd !== null && existing.budgetUsd !== undefined ? String(existing.budgetUsd) : '',
              maxParallel: String(existing ? existing.maxParallel : (defaults.maxParallel || 2)),
              maxRework: String(existing ? existing.maxRework : (defaults.maxRework === undefined ? 1 : defaults.maxRework)),
              taskMaxTurns: String(existing ? (existing.taskMaxTurns || 40) : (defaults.taskMaxTurns || 40)),
              reviewTimeoutSec: String(existing ? (existing.reviewTimeoutSec || 900) : (defaults.reviewTimeoutSec || 900)),
              autoRun: existing ? existing.autoRun !== false : true,
            }
          })
          var f = fs[0], setF = fs[1]
          var busy = !!s.busy['project-save']
          function set(k, v) { setF(function (prev) { var n = Object.assign({}, prev); n[k] = v; return n }) }
          function submit(e) {
            if (e && e.preventDefault) e.preventDefault()
            if (busy) return
            var name = String(f.name || '').trim()
            var goal = String(f.goal || '').trim()
            if (!name) { notify('error', '请填写项目名称'); return }
            if (!goal) { notify('error', '请用客户口吻写下你的需求；说得越具体，产品经理整理 PRD 与后续验收越准确'); return }
            var budget = null
            if (String(f.budget || '').trim() !== '') {
              budget = Number(f.budget)
              if (!isFinite(budget) || budget < 0) { notify('error', '预算必须为不小于 0 的数字，留空表示不设上限'); return }
            }
            var taskTurns = Number(f.taskMaxTurns)
            if (!isFinite(taskTurns) || Math.floor(taskTurns) !== taskTurns || taskTurns < 2 || taskTurns > 120) { notify('error', '单工单最多 Agent 轮次必须是 2–120 的整数'); return }
            var reviewSec = Number(f.reviewTimeoutSec)
            if (!isFinite(reviewSec) || Math.floor(reviewSec) !== reviewSec || reviewSec < 60 || reviewSec > 3600) { notify('error', '单次验收超时必须是 60–3600 的整数秒'); return }
            var payload = {
              name: name, customer: String(f.customer || '').trim(), goal: goal, cwd: String(f.cwd || '').trim(),
              budgetUsd: budget, maxParallel: Number(f.maxParallel), maxRework: Number(f.maxRework),
              taskMaxTurns: taskTurns, reviewTimeoutSec: reviewSec, autoRun: f.autoRun !== false,
            }
            var manualMode = f.autoRun === false
            var pr = existing
              ? act('project-save', 'updateProject', { projectId: existing.id, patch: payload }, '项目设置已保存')
              : act('project-save', 'createProject', { project: payload }, manualMode ? '项目已创建（手动模式）；下一步让产品经理把需求整理为 PRD' : '项目已创建，正在启动全自动交付：产品经理分析需求中…')
            pr.then(function (r) {
              if (!r) return
              props.onClose()
              if (!existing && !manualMode) {
                var prj = r.project
                if (!prj && r.state && Array.isArray(r.state.projects)) prj = r.state.projects.find(function (x) { return x.id === r.state.activeProjectId }) || null
                if (prj && prj.id) act('requirements-analyze', 'analyzeRequirements', { projectId: prj.id }, '全自动交付已启动：需求分析完成后会自动确认 PRD、拆解、派单、验收与终验')
              }
            })
          }
          return h(Modal, { title: existing ? '编辑项目设置' : '新建项目 · 客户提需求', sub: existing ? '调整客户需求、工作目录、成本护栏与全自动交付模式；运行中的项目请先暂停。改动已确认的客户需求/目标会使 PRD 过期，需要产品经理重新分析。' : '你只需像客户一样说清想要什么；默认全自动从需求分析推进到最终验收，无需逐阶段确认。', icon: 'folder', wide: true, onClose: props.onClose, busy: busy },
            h('form', { onSubmit: submit },
              h('div', { className: 'ot-form-grid' },
                h(Field, { label: '项目名称', required: true },
                  h('input', { className: 'ot-input', value: f.name, autoFocus: true, maxLength: 120, placeholder: '例如：产品官网改版', onChange: function (e) { set('name', e.target.value) } })
                ),
                h(Field, { label: '客户 / 对接人（可选）', hint: '例如：市场部-林经理。仅用于项目档案与 PRD 抬头，不影响路由。' },
                  h('input', { className: 'ot-input', value: f.customer, maxLength: 80, placeholder: '例如：市场部-林经理', onChange: function (e) { set('customer', e.target.value) } })
                ),
                h(Field, { label: '预算上限（USD）', hint: '留空 = 不设上限。已知花费达到上限会自动暂停项目。' },
                  h('input', { className: 'ot-input', type: 'number', min: 0, step: '0.01', value: f.budget, placeholder: '例如 2.5', onChange: function (e) { set('budget', e.target.value) } })
                ),
                h(Field, { label: '客户原始需求', required: true, span: true, hint: '不用写技术方案，也不必一次写得完美：说清给谁用、要解决什么问题、希望有什么功能、哪些不能接受。产品经理负责整理成专业 PRD；全自动模式下会直接确认并推进交付，关闭全自动时会停下来待你确认。' },
                  h('textarea', { className: 'ot-textarea', rows: 5, value: f.goal, placeholder: '例如：我们是一个 8 人小团队，现在用聊天记录收集周报，容易漏、也不好查。想做一个简单的团队周报看板：能新增、修改、删除周报，按成员和状态筛选，本周完成和阻塞一目了然，刷新后数据还在。希望月底前能用上，界面清爽、手机也能看。', onChange: function (e) { set('goal', e.target.value) } })
                ),
                h(Field, { label: '工作目录', span: true, hint: '必须是绝对路径；所有员工都在此目录内读写交付物，不访问目录之外的文件。留空使用默认工作区：' + (defaults.cwd || '（未配置）') },
                  h('input', { className: 'ot-input ot-mono', value: f.cwd, placeholder: defaults.cwd || 'C:\\Users\\你\\OneTeamWorkspace', onChange: function (e) { set('cwd', e.target.value) } })
                ),
                h(Field, { label: '最大并行工单数', hint: '同时执行中的工单上限（1–3）。越小越省 token，越大越快。' },
                  h('select', { className: 'ot-select', value: String(f.maxParallel), onChange: function (e) { set('maxParallel', e.target.value) } },
                    [1, 2, 3].map(function (n) { return h('option', { key: n, value: String(n) }, n + ' 张') })
                  )
                ),
                h(Field, { label: '每张工单最多返工次数', hint: '未通过验收时，总监会提出修改项并打回重做，超过上限则判定失败等待人工处理。' },
                  h('select', { className: 'ot-select', value: String(f.maxRework), onChange: function (e) { set('maxRework', e.target.value) } },
                    [0, 1, 2, 3].map(function (n) { return h('option', { key: n, value: String(n) }, n + ' 次') })
                  )
                ),
                h(Field, { label: '单工单最多 Agent 轮次', hint: '2–120，默认 40。限制一张工单内 Agent 的轮次，避免复杂任务被过早截断或无限消耗 token。' },
                  h('input', { className: 'ot-input', type: 'number', min: 2, max: 120, step: 1, value: f.taskMaxTurns, onChange: function (e) { set('taskMaxTurns', e.target.value) } })
                ),
                h(Field, { label: '单次验收超时（秒）', hint: '60–3600，默认 900。总监单工单验收与项目终验共用这个时间预算；交付复杂时调高，避免核验到一半被中止。' },
                  h('input', { className: 'ot-input', type: 'number', min: 60, max: 3600, step: 1, value: f.reviewTimeoutSec, onChange: function (e) { set('reviewTimeoutSec', e.target.value) } })
                ),
                h(AutoRunToggle, { checked: f.autoRun !== false, onChange: function (v) { set('autoRun', v) } })
              ),
              h('div', { className: 'ot-modal-foot' },
                h('button', { type: 'button', className: 'ot-btn ghost', disabled: busy, onClick: props.onClose }, '取消'),
                h('button', { type: 'submit', className: 'ot-btn primary', disabled: busy }, busy ? h(Spinner) : h(Icon, { name: 'check', size: 13 }), busy ? '保存中…' : (existing ? '保存设置' : '创建项目'))
              )
            )
          )
        }

        function ImportProjectModal(props) {
          var s = useStore()
          var cs = React.useState('')
          var cwd = cs[0], setCwd = cs[1]
          var gs = React.useState('')
          var goal = gs[0], setGoal = gs[1]
          var submitting = !!s.busy['project-import']
          var picking = !!s.busy['project-folder-pick']
          var busy = submitting || picking
          var ars = React.useState(true)
          var autoRun = ars[0], setAutoRun = ars[1]

          function browse() {
            if (busy) return
            act('project-folder-pick', 'pickProjectFolder', { initialDir: String(cwd || '').trim() || props.initialDir || '' }).then(function (r) {
              if (!r || r.canceled || !r.path) return
              setCwd(r.path)
            })
          }
          function submit(e) {
            if (e && e.preventDefault) e.preventDefault()
            if (busy) return
            var dir = String(cwd || '').trim()
            var text = String(goal || '').trim()
            if (!dir) { notify('error', '请先选择已有项目文件夹，或粘贴文件夹的绝对路径'); return }
            if (!text) { notify('error', '请用客户口吻描述这次要在已有项目里完成什么需求'); return }
            act('project-import', 'importProject', { cwd: dir, goal: text, autoRun: autoRun }, autoRun ? '已关联已有项目，全自动交付正在启动：分析、确认、拆解、派单、验收与终验自动推进' : '已关联已有项目；下一步让产品经理把需求整理为 PRD').then(function (r) {
              if (!r) return
              var prj = r.project
              if (!prj && r.state && Array.isArray(r.state.projects)) prj = r.state.projects.find(function (x) { return x.id === r.state.activeProjectId }) || null
              if (props.onClose) props.onClose()
              if (prj && prj.id) act('requirements-analyze', 'analyzeRequirements', { projectId: prj.id }, autoRun ? '需求已提交，全自动交付开始推进' : '产品经理已完成 PRD，请确认或补充需求')
            })
          }

          var trimmed = String(cwd || '').trim().replace(/[\\/]+$/, '')
          var parts = trimmed ? trimmed.split(/[\\/]/) : []
          var base = parts.length ? (parts[parts.length - 1] || trimmed) : ''
          return h(Modal, { title: '导入已有项目 · 选文件夹，说需求', sub: '直接使用本机已有项目目录：不复制、不移动、不需要填写项目名与工作目录。选好文件夹后只写需求，默认全自动推进到终验归档，无需逐阶段确认。', icon: 'folder', wide: true, onClose: props.onClose, busy: busy },
            h('form', { onSubmit: submit },
              h('div', { className: 'ot-import-steps' },
                h('span', { className: 'ot-import-step' + (cwd.trim() ? ' on' : '') }, '① 选择已有项目文件夹'),
                h('span', { className: 'ot-import-step' + (goal.trim() ? ' on' : '') }, '② 描述需求'),
                h('span', { className: 'ot-import-step' }, '③ 全自动拆解、执行与验收')
              ),
              h('div', { className: 'ot-import-folder' + (cwd.trim() ? ' chosen' : '') },
                h('div', { className: 'ot-import-folder-ic' }, h(Icon, { name: cwd.trim() ? 'checkCircle' : 'folder', size: 22 })),
                h('div', { className: 'ot-import-folder-main' },
                  h('b', { className: 'ot-import-folder-name' }, cwd.trim() ? (base || cwd.trim()) : '还没有选择项目文件夹'),
                  cwd.trim()
                    ? h('div', { className: 'ot-import-folder-path ot-mono' }, cwd.trim())
                    : h('div', { className: 'ot-hint' }, '点击右侧按钮打开系统文件夹选择框。所选文件夹必须在运行 DSH 的本机上。')
                ),
                h('button', { type: 'button', className: 'ot-btn sm', onClick: browse, disabled: busy }, picking ? h(Spinner) : h(Icon, { name: 'folder', size: 13 }), picking ? '等待选择…' : (cwd.trim() ? '更换文件夹' : '选择文件夹…'))
              ),
              h('div', { className: 'ot-import-fallback' },
                h('label', { className: 'ot-label', htmlFor: 'ot-import-cwd' }, '或直接粘贴文件夹的绝对路径'),
                h('input', { id: 'ot-import-cwd', className: 'ot-input ot-mono', value: cwd, placeholder: '例如 C:\\Users\\你\\Projects\\my-app', onChange: function (e) { setCwd(e.target.value) } }),
                h('div', { className: 'ot-hint' }, '系统选择框打不开时可用这里。文件夹必须已经存在且包含文件；项目名称会自动使用文件夹名' + (base ? '「' + base + '」' : '') + '，之后可在项目设置中修改。')
              ),
              h(Field, { label: '这次想在这个项目里做什么？', required: true, hint: '直接说需求：要新增或修改什么、给谁用、希望达到什么效果。不用再填项目名、客户或工作目录，也不用先手动拆任务。' },
                h('textarea', { className: 'ot-textarea', rows: 5, value: goal, placeholder: '例如：这是一个已有的 React 商城项目。请帮我加一个订单导出功能：订单列表可以按日期筛选，导出当前筛选结果为 CSV，包含订单号、金额、状态；导出的文件在 Excel 打开中文不乱码，并补上对应的测试。', onChange: function (e) { setGoal(e.target.value) } })
              ),
              h(AutoRunToggle, { checked: autoRun, onChange: setAutoRun }),
              h('div', { className: 'ot-import-note' },
                h('div', null, h(Icon, { name: 'file', size: 12, style: { display: 'inline', verticalAlign: '-2px', marginRight: '5px' } }), autoRun ? '导入并描述需求后，全自动完成 PRD 分析 → 自动确认 → 拆单 → 派单 → 逐单验收 → 终验归档。OneTeam 只会在原文件夹内工作；如果已有同名的 OneTeam PRD 文件，会自动换名保存，不覆盖原文件。' : '导入后进入「产品经理分析需求 → 你确认 PRD → 手动拆解、执行与终验」。OneTeam 只会在原文件夹内工作；如果已有同名的 OneTeam PRD 文件，会自动换名保存，不覆盖原文件。'),
                h('div', { style: { marginTop: '4px' } }, h(Icon, { name: 'folder', size: 12, style: { display: 'inline', verticalAlign: '-2px', marginRight: '5px' } }), '执行阶段会在该文件夹写入交付物，建议先在原项目中提交 Git 或做好备份。预算、并行度、模型等默认值之后可在「项目设置 / 团队身份」里调整。')
              ),
              h('div', { className: 'ot-modal-foot' },
                h('button', { type: 'button', className: 'ot-btn ghost', disabled: busy, onClick: props.onClose }, '取消'),
                h('button', { type: 'submit', className: 'ot-btn primary', disabled: busy }, submitting ? h(Spinner) : h(Icon, { name: 'spark', size: 13 }), submitting ? '正在导入…' : (picking ? '选择文件夹中…' : (autoRun ? '导入并自动推进交付' : '导入并生成 PRD')))
              )
            )
          )
        }

        function TaskModal(props) {
          var s = useStore()
          var existing = props.task
          var project = props.project
          var agents = props.data && props.data.agents ? props.data.agents : []
          var assignable = agents.filter(function (a) { return !a.isProductManager && (a.enabled !== false || (existing && a.id === existing.assignee)) })
          var fs = React.useState(function () {
            return {
              title: existing ? existing.title : '',
              description: existing ? (existing.description || '') : '',
              deliverable: existing ? (existing.deliverable || '') : '',
              acceptance: existing ? (existing.acceptance || '') : '',
              assignee: existing ? (existing.assignee || 'auto') : 'auto',
              complex: existing ? !!existing.complex : false,
            }
          })
          var f = fs[0], setF = fs[1]
          var busy = !!s.busy['task-save']
          function set(k, v) {
            setF(function (prev) {
              var n = Object.assign({}, prev)
              n[k] = v
              if (k === 'assignee' && v === 'codex') n.complex = true
              return n
            })
          }
          function submit(e) {
            if (e && e.preventDefault) e.preventDefault()
            if (busy) return
            var title = String(f.title || '').trim()
            if (!title) { notify('error', '请填写工单标题'); return }
            var payload = {
              title: title, description: String(f.description || '').trim(), deliverable: String(f.deliverable || '').trim(),
              acceptance: String(f.acceptance || '').trim(), assignee: f.assignee || 'auto',
              complex: !!f.complex || f.assignee === 'codex',
            }
            if (existing && existing.assignee === payload.assignee) delete payload.assignee
            var pr = existing
              ? act('task-save', 'updateTask', { projectId: project.id, taskId: existing.id, patch: payload }, '工单已更新')
              : act('task-save', 'addTask', { projectId: project.id, task: payload }, '工单已添加')
            pr.then(function (r) { if (r) props.onClose() })
          }
          return h(Modal, { title: existing ? '编辑工单' : '添加工单', sub: existing ? '修改任务范围、交付物与验收标准；执行中的工单不可编辑。' : '一份好工单 = 清晰交付物 + 可检查的验收标准；写不清验收项时，总监不会放行。', icon: 'layers', wide: true, onClose: props.onClose, busy: busy },
            h('form', { onSubmit: submit },
              h('div', { className: 'ot-form-grid' },
                h(Field, { label: '工单标题', required: true, span: true },
                  h('input', { className: 'ot-input', value: f.title, autoFocus: true, maxLength: 160, placeholder: '一个可独立验收的交付单元，例如：实现文档解析模块', onChange: function (e) { set('title', e.target.value) } })
                ),
                h(Field, { label: '任务说明', span: true, hint: '背景、边界、不要做什么，以及需要遵守的接口或设计约束。' },
                  h('textarea', { className: 'ot-textarea', rows: 3, value: f.description, placeholder: '说明要解决的问题、输入输出、约束条件与上下游接口。', onChange: function (e) { set('description', e.target.value) } })
                ),
                h(Field, { label: '交付物', hint: '写明要落盘的文件、路径、格式或可运行命令。' },
                  h('textarea', { className: 'ot-textarea', rows: 2, value: f.deliverable, placeholder: '例如：docs/design.md、src 目录下的可运行实现', onChange: function (e) { set('deliverable', e.target.value) } })
                ),
                h(Field, { label: '验收标准', hint: '写成可逐条检查、可复跑的条件；验收不采信口头自述。' },
                  h('textarea', { className: 'ot-textarea', rows: 2, value: f.acceptance, placeholder: '例如：1. 运行 npm test 全部通过；2. 页面三态齐全且截图核对', onChange: function (e) { set('acceptance', e.target.value) } })
                ),
                h(Field, { label: '负责人', span: true, hint: f.assignee === 'auto' ? (f.complex ? '复杂攻坚：Codex 第一总监优先执行；不可用或执行失败时自动切换 DeepSeek 备用总监。' : '按各成员的擅长领域自动选择最合适的执行者；若全部不匹配，会自动升级给组长/总监处理。') : '指定委派：该成员会被直接派单，不再做专长匹配。' },
                  h('select', { className: 'ot-select', value: f.assignee, onChange: function (e) { set('assignee', e.target.value) } },
                    h('option', { value: 'auto' }, '自动路由 · 按擅长领域匹配'),
                    assignable.map(function (a) {
                      return h('option', { key: a.id, value: a.id }, a.title + ' · ' + a.name + (a.enabled === false ? '（已停用）' : '') + (a.isDirector ? '（' + directorLabel(a) + '）' : ''))
                    })
                  )
                ),
                h('label', { className: 'ot-check', style: { gridColumn: '1 / -1', alignItems: 'flex-start', padding: '9px 10px', borderRadius: '9px', background: 'rgba(255,197,106,.055)', border: '1px solid rgba(255,197,106,.2)' } },
                  h('input', { type: 'checkbox', checked: !!f.complex, onChange: function (e) { set('complex', e.target.checked) } }),
                  h('span', null, h('b', { style: { color: '#ffe0a8' } }, '复杂攻坚任务'), h('span', { className: 'ot-hint' }, '：涉及跨模块架构、算法、疑难根因或高风险变更时勾选。总调度优先交给 Codex 第一总监亲自执行；不可用或执行失败时自动由 DeepSeek 备用总监接管，验收由另一位独立总监负责。普通任务请勿勾选，避免第一总监被低价值工作占用。'))
                )
              ),
              h('div', { className: 'ot-modal-foot' },
                h('button', { type: 'button', className: 'ot-btn ghost', disabled: busy, onClick: props.onClose }, '取消'),
                h('button', { type: 'submit', className: 'ot-btn primary', disabled: busy }, busy ? h(Spinner) : h(Icon, { name: existing ? 'check' : 'plus', size: 13 }), busy ? '保存中…' : (existing ? '保存工单' : '添加工单'))
              )
            )
          )
        }

        // ---------------------------------------------------------- tasks tab
        function TasksTab(props) {
          var s = useStore()
          var data = props.data
          var projects = data.projects || []
          var p = activeProject(data)
          var autoRun = !!(p && p.autoRun !== false)
          var op = React.useState({})
          var open = op[0], setOpen = op[1]
          var pm = React.useState(null)
          var projectModal = pm[0], setProjectModal = pm[1]
          var im = React.useState(false)
          var importModal = im[0], setImportModal = im[1]
          var tm = React.useState(null)
          var taskModal = tm[0], setTaskModal = tm[1]
          React.useEffect(function () {
            var init = {}
            if (p && p.tasks) p.tasks.forEach(function (t) { if (t.status === 'failed' || t.status === 'reworking') init[t.id] = true })
            setOpen(init)
            setTaskModal(null)
            setImportModal(false)
          }, [p && p.id])
          function toggleTask(id) { setOpen(function (prev) { var n = Object.assign({}, prev); if (n[id]) delete n[id]; else n[id] = true; return n }) }
          function busyOf(k) { return !!(s.busy && s.busy[k]) }
          function switchProject(id) { if (!id || (p && id === p.id)) return; act('active-project', 'setActiveProject', { projectId: id }) }
          function plan() {
            act('project-plan', 'planProject', { projectId: p.id }, '总监拆解完成，已生成工单').then(function (r) {
              if (r && r.tasks && r.tasks.length) {
                var init = {}
                r.tasks.forEach(function (t) { init[t.id] = true })
                setOpen(init)
              }
            })
          }
          function start() { act('project-start', 'startProject', { projectId: p.id }, '项目已启动，调度器开始派单') }
          function pause() { act('project-pause', 'pauseProject', { projectId: p.id }, '已暂停：等待当前运行收尾，不再派发新工单') }
          function resume() { act('project-resume', 'resumeProject', { projectId: p.id }, '项目继续执行，未完成工单重新排队') }
          function cancel() {
            if (!window.confirm('终止项目「' + p.name + '」？\n所有未完成工单会标记为已取消；已产生的结果与费用保留。')) return
            act('project-cancel', 'cancelProject', { projectId: p.id }, '项目已终止，报告已更新')
          }
          function remove() {
            if (!window.confirm('删除项目「' + p.name + '」？\n将移除项目状态、工单、事件与报告索引，且不可撤销。')) return
            act('project-delete', 'deleteProject', { projectId: p.id }, '项目已删除')
          }
          function finalReview() {
            var pid = p.id
            act('project-final', 'finalReviewProject', { projectId: pid }).then(function (r) {
              if (!r) return
              var pr = r.state && r.state.projects ? r.state.projects.find(function (x) { return x.id === pid }) : null
              var fr = pr && pr.finalReview
              if (fr && fr.verdict === 'pass') notify('success', '项目终验通过，交付验收完成')
              else notify('info', fr ? '总监终验未通过：' + (fr.reason || '请查看验收意见') : '总监终验已结束，请查看验收报告')
            })
          }
          function deleteTask(t) {
            if (!window.confirm('删除工单「' + t.title + '」？此操作不可撤销。')) return
            act('task-delete-' + t.id, 'deleteTask', { projectId: p.id, taskId: t.id }, '工单已删除')
          }
          function retryTask(t) {
            if (!window.confirm('重试工单「' + t.title + '」？\n将重新执行、再次由总监验收，并产生新的模型调用费用。')) return
            act('task-retry-' + t.id, 'retryTask', { projectId: p.id, taskId: t.id }, '工单已重新排队')
          }
          var toolbar = h('div', { className: 'ot-toolbar' },
            h('div', { className: 'ot-toolbar-left' },
              h('span', { className: 'ot-label', style: { whiteSpace: 'nowrap' } }, h(Icon, { name: 'layers', size: 13 }), '当前项目'),
              projects.length ? h('select', { className: 'ot-select', value: p ? p.id : '', onChange: function (e) { switchProject(e.target.value) } },
                projects.map(function (pr) {
                  return h('option', { key: pr.id, value: pr.id }, (PROJECT_STATUS[pr.status] || [pr.status])[0] + ' · ' + pr.name)
                })
              ) : h('span', { className: 'ot-hint' }, '还没有项目'),
              p ? h(StatusPill, { status: p.status }) : null
            ),
            h('div', { className: 'ot-toolbar-right' },
              h('button', { type: 'button', className: 'ot-btn primary sm', onClick: function () { setImportModal(true) } }, h(Icon, { name: 'folder', size: 13 }), '导入已有项目'),
              h('button', { type: 'button', className: 'ot-btn ghost sm', onClick: function () { setProjectModal({ project: null }) } }, h(Icon, { name: 'plus', size: 13 }), '新建项目')
            )
          )
          var modals = h(React.Fragment, null,
            projectModal ? h(ProjectModal, { data: data, project: projectModal.project, onClose: function () { setProjectModal(null) } }) : null,
            importModal ? h(ImportProjectModal, { initialDir: p ? p.cwd : '', onClose: function () { setImportModal(false) } }) : null,
            taskModal && p ? h(TaskModal, { data: data, project: p, task: taskModal.task, onClose: function () { setTaskModal(null) } }) : null
          )
          if (!p) {
            return h(React.Fragment, null,
              toolbar,
              h('div', { className: 'ot-card' },
                h('div', { className: 'ot-empty', style: { padding: '38px 18px' } },
                  h('span', { className: 'ot-empty-ic' }, h(Icon, { name: 'folder', size: 34 })),
                  h('b', { style: { fontSize: '14px' } }, '已有项目，选文件夹写需求；或从零新建'),
                  h('span', null, '已有项目：选择文件夹 → 描述这次的需求 → 全自动交付（默认）完成 PRD 分析、自动确认、总监拆解、团队执行、逐单验收与终验归档，全程在原文件夹内工作，不复制、不移动已有代码。也可以关闭全自动交付，改为逐阶段手动确认。'),
                  h('div', { className: 'ot-inline', style: { gap: '7px', marginTop: '4px', justifyContent: 'center' } },
                    h('button', { type: 'button', className: 'ot-btn primary', onClick: function () { setImportModal(true) } }, h(Icon, { name: 'folder', size: 13 }), '导入已有项目'),
                    h('button', { type: 'button', className: 'ot-btn ghost', onClick: function () { setProjectModal({ project: null }) } }, h(Icon, { name: 'plus', size: 13 }), '新建空白项目')
                  )
                )
              ),
              modals
            )
          }
          var planning = !!((p.runtime && p.runtime.planning) || (p.plan && p.plan.status === 'running'))
          var req = p.requirements || null
          var reqRunning = !!((p.runtime && p.runtime.analyzingRequirements) || (req && req.status === 'running') || busyOf('requirements-analyze'))
          var reqReady = !!(req && req.status === 'done' && req.data && req.confirmedAt && !req.stale)
          var editableStatus = ['draft', 'paused', 'needs_attention'].indexOf(p.status) >= 0
          var editable = editableStatus && !planning && !reqRunning
          var done = p.tasks.filter(function (t) { return t.status === 'completed' }).length
          var total = p.tasks.length
          var pct = total ? Math.round((done / total) * 100) : 0
          var allDone = total > 0 && done === total
          var counts = {}
          p.tasks.forEach(function (t) { counts[t.status] = (counts[t.status] || 0) + 1 })
          var statusOrder = ['pending', 'running', 'reviewing', 'reworking', 'completed', 'failed', 'blocked', 'cancelled']
          var actions = []
          function pushBtn(key, cls, icon, label, handler, opts) {
            opts = opts || {}
            var b = busyOf(key)
            actions.push(h('button', {
              key: key, type: 'button', className: 'ot-btn ' + cls + ' sm', disabled: !!opts.disabled || b, title: opts.title || undefined, onClick: handler,
            }, b ? h(Spinner) : h(Icon, { name: icon, size: 12 }), b && opts.busyLabel ? opts.busyLabel : label))
          }
          var anyWork = busyOf('project-plan') || busyOf('project-start') || busyOf('project-pause') || busyOf('project-resume') || busyOf('project-cancel') || busyOf('project-delete') || busyOf('project-final') || busyOf('requirements-analyze') || busyOf('requirements-confirm') || busyOf('requirements-cancel')
          if (!autoRun) {
            if (p.status === 'draft' && !planning && !reqRunning && reqReady) {
              if (!p.tasks.length) pushBtn('project-plan', 'primary', 'spark', p.plan && p.plan.status === 'failed' ? '重新拆解 PRD' : '总监按 PRD 拆解', plan, { disabled: anyWork, busyLabel: '总监拆解中…', title: 'PRD 已确认；由项目总监把 PRD 拆解为可验收工单（会产生一次模型调用）' })
              if (p.tasks.length) pushBtn('project-start', 'primary', 'play', '开始执行', start, { disabled: anyWork, busyLabel: '启动中…', title: '调度器按并行度与专长开始派单；执行前会再次校验 PRD 已确认且未过期' })
            } else if (p.status === 'draft' && !planning && !reqRunning && !reqReady && !p.tasks.length && p.plan && p.plan.status !== 'done') {
              actions.push(h('button', { key: 'need-prd', type: 'button', className: 'ot-btn primary sm', disabled: true, title: reqRunning ? '产品经理正在分析需求，请等待并确认 PRD' : '请先在上方完成产品需求对接并确认 PRD' }, h(Spinner), reqRunning ? '产品经理整理 PRD 中…' : '等待客户确认 PRD'))
            }
          } else {
            var autoStuck = (req && (req.status === 'failed' || req.status === 'cancelled')) || (p.plan && p.plan.status === 'failed') || p.status === 'needs_attention'
            if (autoRun && p.status === 'draft' && !planning && !reqRunning && reqReady && p.plan && p.plan.status === 'failed') {
              pushBtn('project-plan', 'primary', 'refresh', '重试自动拆解', plan, { disabled: anyWork, busyLabel: '总监拆解中…', title: '保留已确认的 PRD 与模型配置，重新由总监拆解；成功后会自动续跑派单、验收与终验' })
            }
            if (autoRun && p.status === 'needs_attention' && allDone && !planning && !reqRunning) {
              pushBtn('project-final', 'violet', 'shield', '重试自动终验', finalReview, { disabled: anyWork, busyLabel: '总监终验中…', title: '全部工单已通过验收；重新提交总监终验并继续自动归档' })
            }
            if (!autoStuck && ['draft', 'running', 'finalizing'].indexOf(p.status) >= 0) {
              actions.push(h('span', { key: 'auto-run', className: 'ot-hint', style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, h(Spinner), ' 全自动交付推进中，无需手动点击'))
            }
          }
          if (p.status === 'running' || p.status === 'finalizing') {
            pushBtn('project-pause', 'warn', 'pause', '暂停', pause, { disabled: anyWork, busyLabel: '暂停中…', title: '等待当前运行收尾，不再派发新工单' })
          }
          if (p.status === 'paused') {
            pushBtn('project-resume', 'primary', 'play', '继续执行', resume, { disabled: anyWork, busyLabel: '恢复中…' })
          }
          if (editable && reqReady && !autoRun) {
            pushBtn('task-add', 'ghost', 'plus', '手工添加工单', function () { setTaskModal({ task: null }) }, { disabled: anyWork, title: 'PRD 已确认；手工添加一张可验收工单（不会触发总监拆解）' })
          }
          if (editableStatus && !planning) pushBtn('project-edit', 'ghost', 'edit', '项目设置', function () { setProjectModal({ project: p }) }, { disabled: anyWork })
          if (p.status === 'running' || p.status === 'paused' || p.status === 'needs_attention') {
            if (!planning) pushBtn('project-cancel', 'ghost', 'xCircle', '终止项目', cancel, { disabled: anyWork, busyLabel: '终止中…' })
          }
          if (allDone && !planning && !autoRun && p.status !== 'finalizing' && !(p.status === 'running')) {
            pushBtn('project-final', 'violet', 'shield', p.status === 'completed' ? '重新终验' : '提交总监终验', finalReview, { disabled: anyWork, busyLabel: '总监终验中…', title: '由项目总监复核全部交付物并给出最终验收结论' })
          }
          if (p.finalReview || p.reportPath || p.status === 'completed') {
            actions.push(h('button', { key: 'view-report', type: 'button', className: 'ot-btn sm', onClick: function () { setStore({ tab: 'report' }) } }, h(Icon, { name: 'file', size: 12 }), '验收报告'))
          }
          if (!planning && p.status !== 'running' && p.status !== 'finalizing') pushBtn('project-delete', 'danger', 'trash', '删除', remove, { disabled: anyWork || (p.runtime && p.runtime.activeRunIds && p.runtime.activeRunIds.length > 0), title: '仅非运行中的项目可删除' })

          var planBox = null
          if (planning || (p.plan && p.plan.status === 'running')) {
            planBox = h('div', { className: 'ot-alert info', style: { marginTop: '12px' } }, h(Spinner), h('span', null, (autoRun ? '全自动交付 · ' : '') + '总监池正在拆解目标并生成可验收工单（Codex 第一总监优先；不可用或失败时 DeepSeek 备用总监自动接管）… 拆完会自动派单、逐单验收并终验，无需重复点击。'))
          } else if (p.plan && p.plan.status === 'failed') {
            planBox = h('div', { className: 'ot-alert', style: { marginTop: '12px' } }, h(Icon, { name: 'alert', size: 14 }), h('span', null, '智能拆解失败：' + (p.plan.error || '未知错误') + (autoRun ? '\n请修正项目目标或模型配置后重试；也可在「项目设置」关闭全自动交付改为手工处理。' : '\n可修正项目目标后重试，或手工添加工单。')))
          } else if (p.plan && p.plan.status === 'done' && p.plan.summary) {
            planBox = h('div', { className: 'ot-alert ok', style: { marginTop: '12px' } }, h(Icon, { name: 'spark', size: 14 }), h('span', null, '总监拆解说明' + (p.plan.directorName ? '（' + p.plan.directorName + (p.plan.fallbackUsed ? ' · 备用总监接管' : ' · 总监池主拆') + '）' : '') + '：' + p.plan.summary))
          } else if (p.status === 'needs_attention') {
            var fr = p.finalReview
            var why = fr && fr.verdict !== 'pass' ? ('总监终验未通过：' + (fr.reason || '请查看验收报告')) : ('部分工单未通过验收或执行失败。展开对应工单查看总监意见，处理后重试；' + (autoRun ? '重试后全自动交付会继续推进剩余工单、逐单验收与终验。' : '全部通过后再次提交终验。'))
            planBox = h('div', { className: 'ot-alert warn', style: { marginTop: '12px' } }, h(Icon, { name: 'alert', size: 14 }), h('span', null, why))
          }
          var projectCard = h('div', { className: 'ot-card ot-project-card' },
            h('div', { className: 'ot-project-head' },
              h('div', { style: { minWidth: 0, flex: 1 } },
                h('div', { className: 'ot-project-titleline' },
                  h('h2', { className: 'ot-project-name' }, p.name),
                  h(StatusPill, { status: p.status }),
                  autoRun ? h(Pill, { tone: 'ok' }, h(Icon, { name: 'spark', size: 10 }), '全自动交付') : h(Pill, { tone: 'muted' }, '手动确认模式'),
                  p.imported ? h(Pill, { tone: 'cyan' }, h(Icon, { name: 'folder', size: 10 }), '已有项目') : null,
                  p.budgetUsd ? h(Pill, { tone: 'amber' }, '预算 ' + usd(p.budgetUsd)) : null,
                  p.finalReview && p.finalReview.verdict === 'pass' ? h(Pill, { tone: 'ok' }, h(Icon, { name: 'checkCircle', size: 11 }), '已通过总监终验') : null
                ),
                  h('p', { className: 'ot-project-goal' }, p.goal),
                  p.customer ? h('div', { className: 'ot-hint', style: { marginBottom: '7px' } }, h(Icon, { name: 'users', size: 11, style: { display: 'inline', verticalAlign: '-1px', marginRight: '4px' } }), '客户 / 对接人：' + p.customer) : null,
                h('div', { className: 'ot-project-meta' },
                  h('span', { className: 'ot-tag ot-mono', title: '工作目录：' + p.cwd }, h(Icon, { name: 'folder', size: 11, style: { display: 'inline', verticalAlign: '-2px', marginRight: '4px' } }), short(p.cwd, 46)),
                  h('span', { className: 'ot-tag' }, '并行上限 ' + p.maxParallel),
                  h('span', { className: 'ot-tag' }, '每单最多返工 ' + p.maxRework + ' 次'),
                  h('span', { className: 'ot-tag' }, '创建于 ' + dateTimeStr(p.createdAt))
                ),
                total ? h('div', { className: 'ot-task-stats' },
                  statusOrder.filter(function (k) { return counts[k] }).map(function (k) {
                    return h('span', { key: k, className: 'ot-stat-pill' }, (TASK_STATUS[k] || [k])[0], h('b', null, counts[k]))
                  })
                ) : null,
                h('div', { className: 'ot-progress-row' },
                  h('div', { className: 'ot-progress' + (p.status === 'needs_attention' ? ' amber' : '') }, h('i', { style: { width: pct + '%' } })),
                  h('span', { className: 'ot-progress-label' }, done + ' / ' + total + ' 已验收 · ' + pct + '%')
                )
              ),
              h('div', { className: 'ot-project-actions' }, actions)
            ),
            planBox,
            p.budgetUsd ? h('div', { style: { marginTop: '11px' } },
              h('div', { className: 'ot-inline', style: { justifyContent: 'space-between', fontSize: '11px', color: 'var(--muted)' } },
                h('span', null, '已知成本 / 预算'),
                h('span', { className: 'ot-mono' }, usd(p.usage.costUsd) + ' / ' + usd(p.budgetUsd) + (p.usage.budgetPct !== null ? '（' + p.usage.budgetPct + '%）' : ''))
              ),
              h('div', { style: { marginTop: '4px' } },
                h('div', { className: 'ot-progress ' + (p.usage.budgetPct >= 90 ? 'red' : p.usage.budgetPct >= 70 ? 'amber' : '') + ' ' + (p.usage.budgetPct >= 70 && p.usage.budgetPct < 90 ? 'amber' : '') }, h('i', { style: { width: Math.min(100, p.usage.budgetPct || 0) + '%' } }))
              )
            ) : null
          )
          var sortedTasks = p.tasks.slice().sort(function (a, b) { return (Number(a.order) || 0) - (Number(b.order) || 0) })
          var taskList = sortedTasks.length ? h('div', { className: 'ot-tasks' },
            sortedTasks.map(function (t) {
              var isOpen = !!open[t.id]
              var planned = t.agentId || t.plannedAgentId
              var assigneeLabel = t.agentId ? (t.agentName || agentName(data, t.agentId)) : (planned ? agentName(data, planned) + '（计划）' : '未分配')
              var activeTask = ['running', 'reviewing', 'reworking'].indexOf(t.status) >= 0
              var canEditTask = editable && !activeTask
              var canDeleteTask = editable && !activeTask
              var canRetry = ['failed', 'blocked', 'cancelled'].indexOf(t.status) >= 0 && ['running', 'finalizing', 'cancelled'].indexOf(p.status) < 0
              var rv = t.review
              var passedReview = rv && rv.verdict === 'pass'
              return h('div', { key: t.id, className: 'ot-task status-' + t.status + (isOpen ? ' open' : '') },
                h('div', {
                  className: 'ot-task-head', role: 'button', tabIndex: 0, 'aria-expanded': isOpen,
                  onClick: function () { toggleTask(t.id) },
                  onKeyDown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTask(t.id) } },
                },
                  h('span', { className: 'ot-task-no' }, '#' + String((Number(t.order) || 0) + 1).padStart(2, '0')),
                  h('div', { className: 'ot-task-main' },
                    h('div', { className: 'ot-task-titleline' }, h('span', { className: 'ot-task-title' }, t.title), t.complex ? h(Pill, { tone: 'amber' }, '复杂攻坚') : null),
                    h('div', { className: 'ot-task-sub' },
                      h('span', null, '负责人 ', h('b', null, assigneeLabel)),
                      h('span', null, '·'),
                      h('span', null, t.complex ? '复杂攻坚 · 总监池可亲自执行' : (t.assignee === 'auto' ? '专长自动路由' : '指定委派')),
                      t.reworkCount ? h('span', null, '· 已返工 ' + t.reworkCount + ' 次') : null,
                      t.attempts ? h('span', null, '· 执行 ' + t.attempts + ' 次') : null,
                      t.dependsOn && t.dependsOn.length ? h('span', null, '· 前置 ' + t.dependsOn.length + ' 单') : null
                    )
                  ),
                  h('div', { className: 'ot-task-right' },
                    h(StatusPill, { kind: 'task', status: t.status }),
                    h('span', { className: 'ot-chevron', style: { color: 'var(--dim)', display: 'inline-flex' } }, h(Icon, { name: 'chevron', size: 14 }))
                  )
                ),
                isOpen ? h('div', { className: 'ot-task-body' },
                  h('div', { className: 'ot-kv-grid' },
                    h('div', null, h('div', { className: 'ot-kv-label' }, '任务说明'), h('div', { className: 'ot-kv-text' }, val(t.description))),
                    h('div', null, h('div', { className: 'ot-kv-label' }, '交付物'), h('div', { className: 'ot-kv-text' }, val(t.deliverable))),
                    h('div', null, h('div', { className: 'ot-kv-label' }, '验收标准'), h('div', { className: 'ot-kv-text' }, val(t.acceptance)))
                  ),
                  t.error ? h('div', { className: 'ot-alert' }, h(Icon, { name: 'alert', size: 14 }), h('span', null, t.error)) : null,
                  t.workerReport ? h('div', { className: 'ot-report-box' },
                    h('div', { className: 'ot-report-head' }, h(Icon, { name: 'terminal', size: 13 }), '员工自检与交付回报'),
                    h('pre', { className: 'ot-report-text' }, t.workerReport)
                  ) : activeTask ? h('div', { className: 'ot-report-box pending' },
                    h('div', { className: 'ot-report-head' }, h(Spinner), t.status === 'reviewing' ? '等待总监验收…' : (t.status === 'reworking' ? '按总监意见返工中…' : '员工执行中，等待交付回报…')),
                    h('pre', { className: 'ot-report-text' }, '运行完成后，这里会显示员工的自检结果与交付说明；总监将独立验收，不采信口头自述。')
                  ) : null,
                  rv ? h('div', { className: 'ot-report-box ' + (passedReview ? '' : 'reject') },
                    h('div', { className: 'ot-report-head' },
                      h(Icon, { name: passedReview ? 'checkCircle' : 'xCircle', size: 13 }), '总监验收 · ' + (passedReview ? '通过' : '未通过'),
                      h(Pill, { tone: passedReview ? 'ok' : 'err' }, (rv.score === undefined || rv.score === null ? '—' : rv.score) + ' / 100'),
                      rv.reviewerName ? h('span', { className: 'ot-hint' }, rv.reviewerName + ' · ' + dateTimeStr(rv.at)) : null
                    ),
                    h('pre', { className: 'ot-report-text' }, rv.reason || '（无验收说明）'),
                    rv.issues && rv.issues.length ? h('div', null, h('div', { className: 'ot-kv-label', style: { marginTop: '6px' } }, '发现的问题'), h('ul', { className: 'ot-report-issues' }, rv.issues.map(function (x, i) { return h('li', { key: i }, String(x)) }))) : null,
                    rv.requiredChanges && rv.requiredChanges.length ? h('div', null, h('div', { className: 'ot-kv-label', style: { marginTop: '6px' } }, '必须修改'), h('ul', { className: 'ot-report-issues' }, rv.requiredChanges.map(function (x, i) { return h('li', { key: i }, String(x)) }))) : null
                  ) : (t.status === 'completed' ? h('div', { className: 'ot-report-box' }, h('div', { className: 'ot-report-head' }, h(Icon, { name: 'checkCircle', size: 13 }), '工单已通过验收')) : null),
                  h('div', { className: 'ot-task-foot' },
                    h('div', { className: 'ot-hint' }, t.lastRunId ? ('最近运行 ' + t.lastRunId + (t.finishedAt ? ' · 完成于 ' + dateTimeStr(t.finishedAt) : '')) : '尚无运行记录'),
                    h('div', { className: 'ot-inline', style: { gap: '6px', flexWrap: 'wrap' } },
                      canRetry ? h('button', { type: 'button', className: 'ot-btn sm warn', disabled: busyOf('task-retry-' + t.id), onClick: function () { retryTask(t) } }, busyOf('task-retry-' + t.id) ? h(Spinner) : h(Icon, { name: 'refresh', size: 12 }), '重试本单') : null,
                      canEditTask ? h('button', { type: 'button', className: 'ot-btn sm ghost', onClick: function () { setTaskModal({ task: t }) } }, h(Icon, { name: 'edit', size: 12 }), '编辑') : null,
                      canDeleteTask ? h('button', { type: 'button', className: 'ot-btn sm ghost', disabled: busyOf('task-delete-' + t.id), onClick: function () { deleteTask(t) } }, h(Icon, { name: 'trash', size: 12 }), '删除') : null
                    )
                  )
                ) : null
              )
            })
          ) : h('div', { className: 'ot-card' },
            h('div', { className: 'ot-empty' },
              h('span', { className: 'ot-empty-ic' }, h(Icon, { name: 'inbox', size: 30 })),
              h('b', null, '还没有工单'),
              h('span', null, autoRun
                ? (reqReady ? 'PRD 已自动确认，正在自动拆解为可验收工单…' : '请先在上方选择已有项目或新建项目并描述需求；全自动交付会完成 PRD 分析、确认、拆单、派单、逐单验收与终验归档。')
                : (reqReady ? 'PRD 已由客户确认：让总监按 PRD 拆解为可验收工单，或在草稿状态下手工添加工单。每张工单都必须写清交付物和验收标准。' : '先在上方完成「产品经理需求对接 → 客户确认 PRD」，然后由总监把 PRD 拆解为可验收工单；确认前不会派发开发任务。')),
              h('div', { className: 'ot-inline', style: { gap: '7px', flexWrap: 'wrap', justifyContent: 'center' } },
                !autoRun && reqReady && (editableStatus && !planning && !p.plan || (editable && p.plan && p.plan.status === 'failed')) ? h('button', { type: 'button', className: 'ot-btn primary sm', disabled: anyWork, onClick: plan }, busyOf('project-plan') ? h(Spinner) : h(Icon, { name: 'spark', size: 13 }), '总监按 PRD 智能拆解') : null,
                !autoRun && editable && reqReady ? h('button', { type: 'button', className: 'ot-btn sm', disabled: anyWork, onClick: function () { setTaskModal({ task: null }) } }, h(Icon, { name: 'plus', size: 13 }), '手工添加工单') : null,
                !reqReady && (!autoRun || reqRunning) ? h('span', { className: 'ot-hint' }, reqRunning ? (autoRun ? '全自动交付：产品经理正在分析需求，请稍候…' : '产品经理正在分析需求，请稍候…') : '等待 PRD 确认') : null
              )
            )
          )
          return h(React.Fragment, null,
            toolbar,
            projectCard,
            h(RequirementsPanel, { p: p, data: data }),
            h('div', { className: 'ot-inline', style: { justifyContent: 'space-between', marginTop: '2px' } },
              h('div', { className: 'ot-section-title' }, h(Icon, { name: 'layers', size: 14 }), '工单列表', h('span', { className: 'ot-hint', style: { fontWeight: 400 } }, '共 ' + total + ' 张 · 点击展开交付物与验收意见')),
              editable && reqReady && !autoRun ? h('button', { type: 'button', className: 'ot-btn sm ghost', disabled: anyWork, onClick: function () { setTaskModal({ task: null }) } }, h(Icon, { name: 'plus', size: 12 }), '添加工单') : null
            ),
            taskList,
            modals
          )
        }

        // ----------------------------------------------------------- team tab
        function AgentModal(props) {
          var s = useStore()
          var existing = props.agent
          var mstate = React.useState({ loading: true, error: '', data: null })
          var ml = mstate[0], setMl = mstate[1]
          var fs = React.useState(function () {
            return {
              name: existing.name || '', title: existing.title || '', department: existing.department || '',
              expertise: (existing.expertise || []).join('、'), persona: existing.persona || '',
              enabled: existing.enabled !== false, isDirector: !!existing.isDirector,
              model: existing.model || '', llmProvider: existing.llmProvider || '',
            }
          })
          var f = fs[0], setF = fs[1]
          var busy = !!s.busy['agent-save']
          React.useEffect(function () {
            var alive = true
            setMl({ loading: true, error: '', data: null })
            request('listAgentModels', { agentId: existing.id }).then(function (r) {
              if (!alive) return
              setMl({ loading: false, error: '', data: r || null })
            }).catch(function (err) {
              if (!alive) return
              setMl({ loading: false, error: (err && err.message) ? err.message : String(err), data: null })
            })
            return function () { alive = false }
          }, [existing.id])
          function set(k, v) {
            setF(function (prev) {
              var n = Object.assign({}, prev)
              n[k] = v
              if (k === 'isDirector' && v) n.enabled = true
              return n
            })
          }
          function setModelValue(value) {
            setF(function (prev) {
              var n = Object.assign({}, prev)
              if (!value) { n.model = ''; n.llmProvider = ''; return n }
              if (existing.provider === 'dsh') {
                var at = value.indexOf('::')
                n.llmProvider = at >= 0 ? value.slice(0, at) : ''
                n.model = at >= 0 ? value.slice(at + 2) : value
              } else {
                n.model = value
                n.llmProvider = ''
              }
              return n
            })
          }
          function submit(e) {
            if (e && e.preventDefault) e.preventDefault()
            if (busy) return
            var name = String(f.name || '').trim(), title = String(f.title || '').trim(), persona = String(f.persona || '').trim()
            var expertise = String(f.expertise || '').split(/[,，、\n|;；]+/).map(function (x) { return x.trim() }).filter(Boolean)
            if (!name) { notify('error', '请填写显示名'); return }
            if (!title) { notify('error', '请填写职位，例如：前端工程师 / 文档设计师'); return }
            if (!expertise.length) { notify('error', '至少保留一个擅长领域标签，路由会按它匹配工单'); return }
            if (!persona) { notify('error', '请填写工作准则，它会进入该 Agent 的系统提示词'); return }
            var patch = {
              name: name, title: title, department: String(f.department || '').trim(), expertise: expertise,
              persona: persona, enabled: !!f.enabled, isDirector: existing.isProductManager ? false : !!f.isDirector,
              model: String(f.model || '').trim(), llmProvider: existing.provider === 'dsh' ? String(f.llmProvider || '').trim() : '',
            }
            act('agent-save', 'saveAgent', { agentId: existing.id, patch: patch }, existing.name + ' 的配置已更新').then(function (r) { if (r) props.onClose() })
          }
          var md = ml.data || {}
          var models = Array.isArray(md.models) ? md.models : []
          var isDsh = existing.provider === 'dsh'
          var curValue = isDsh ? (f.model ? (String(f.llmProvider || '') + '::' + f.model) : '') : (f.model || '')
          var hasCurrent = models.some(function (m) { return m && m.id === f.model && (!isDsh || m.provider === f.llmProvider) })
          var modelOptions = []
          var autoLabel = '自动（引擎默认模型）'
          if (existing.provider === 'codex') autoLabel = '默认（' + (md.defaultModel || 'gpt-6.3-astra') + '）'
          else if (isDsh) {
            autoLabel = '自动（跟随当前默认路由）'
            if (md.defaultProvider && md.defaultModel) autoLabel += ' · ' + md.defaultProvider + ' / ' + md.defaultModel
          } else if (md.defaultModel) autoLabel = '自动（引擎默认 · ' + md.defaultModel + '）'
          modelOptions.push(h('option', { key: '__auto__', value: '' }, autoLabel))
          if (isDsh) {
            var groupOrder = []
            var groupMap = {}
            models.forEach(function (m) {
              var pid = String(m.provider || '')
              if (!groupMap[pid]) { groupMap[pid] = { pid: pid, name: m.providerName || pid, items: [] }; groupOrder.push(pid) }
              groupMap[pid].items.push(m)
            })
            groupOrder.forEach(function (pid) {
              var g = groupMap[pid]
              modelOptions.push(h('optgroup', { key: 'g-' + pid, label: g.name + ' (' + pid + ')' },
                g.items.map(function (m) {
                  var text = (m.name || m.id) + (m.name && m.name !== m.id ? ' (' + m.id + ')' : '')
                  if (m.badge) text += ' · ' + m.badge
                  if (m.isDefault) text += ' · 当前默认'
                  return h('option', { key: 'm-' + pid + '-' + m.id, value: pid + '::' + m.id }, text)
                })
              ))
            })
          } else {
            models.forEach(function (m) {
              var text = m.name || m.id
              if (m.name && m.name !== m.id) text += ' (' + m.id + ')'
              if (m.isDefault) text += ' · 默认'
              modelOptions.push(h('option', { key: 'm-' + m.id, value: m.id }, text))
            })
          }
          if (f.model && !hasCurrent) {
            modelOptions.push(h('option', { key: '__saved__', value: curValue },
              (isDsh && f.llmProvider ? f.llmProvider + ' / ' : '') + f.model + '（当前已保存 · 未在目录中发现）'))
          }
          return h(Modal, {
            title: '编辑身份与模型 · ' + existing.name,
            sub: '身份即路由依据：职位、擅长领域与工作准则都会影响总监如何派单，以及该 Agent 如何执行与自检；模型可以按任务需要单独自选。',
            icon: 'users', wide: true, onClose: props.onClose, busy: busy,
          },
            h('form', { onSubmit: submit },
              h('div', { className: 'ot-alert info', style: { marginBottom: '11px' } },
                h(Icon, { name: 'shield', size: 14 }),
                h('span', null, '底层引擎固定为 ' + (PROVIDER_LABEL[existing.provider] || existing.provider) + '，模型可在下方自选（列表来自该引擎自己的配置 / CLI / 注册表）。' + (existing.isProductManager ? '产品经理是独立的逻辑角色，负责对接客户、需求分析与产出 PRD，不承接普通执行工单，也不可设为项目总监。' : '这里还可修改组织身份（显示名、职位、部门、擅长领域、工作准则、启用状态与总监归属）。'))
              ),
              h('div', { className: 'ot-form-grid' },
                h(Field, { label: '显示名', required: true },
                  h('input', { className: 'ot-input', value: f.name, maxLength: 40, autoFocus: true, onChange: function (e) { set('name', e.target.value) } })
                ),
                h(Field, { label: '职位', required: true, hint: '例如：前端与全栈工程师、视觉与文档设计师、项目总监' },
                  h('input', { className: 'ot-input', value: f.title, maxLength: 60, onChange: function (e) { set('title', e.target.value) } })
                ),
                h(Field, { label: '部门', hint: '用于监管面板展示，例如：研发部 / 设计部 / 项目管理办公室' },
                  h('input', { className: 'ot-input', value: f.department, maxLength: 40, onChange: function (e) { set('department', e.target.value) } })
                ),
                h(Field, { label: '模型选择（每个 Agent 独立）', span: true },
                  h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
                    h('select', { className: 'ot-select', value: curValue, disabled: ml.loading || !!ml.error || busy, 'aria-label': '模型选择', style: { width: '100%', maxWidth: '100%' }, onChange: function (e) { setModelValue(e.target.value) } }, modelOptions),
                    ml.loading ? h('div', { className: 'ot-hint' }, h('span', { className: 'ot-spinner', style: { verticalAlign: '-2px', marginRight: '5px' } }), '正在读取该引擎的可用模型…') : null,
                    ml.error ? h('div', { className: 'ot-hint', style: { color: '#ffb454' } }, '模型目录读取失败：' + ml.error + '。当前已保存的选择保持不变，可继续修改其它身份字段。') : null,
                    md.warning ? h('div', { className: 'ot-hint', style: { color: '#ffb454' } }, '模型目录提示：' + md.warning) : null,
                    (!ml.loading && !ml.error) ? h('div', { className: 'ot-hint' }, '共发现 ' + models.length + ' 个可选模型' + (md.source ? ' · 来源：' + md.source : '') + '。选择只影响当前这个 Agent；切换到新模型后第一次调用前建议点一次「测试连通」。') : null
                  )
                ),
                h(Field, { label: '擅长领域标签', required: true, hint: '用顿号、逗号或换行分隔；工单会按这些标签做专长匹配。' },
                  h('input', { className: 'ot-input', value: f.expertise, placeholder: '例如：前端开发、文档处理、代码审查', onChange: function (e) { set('expertise', e.target.value) } })
                ),
                h(Field, { label: '工作准则 / Persona', required: true, span: true, hint: '写清它的做事方式、输出规范与自检要求；这段文字会进入系统提示词。' },
                  h('textarea', { className: 'ot-textarea', rows: 5, value: f.persona, onChange: function (e) { set('persona', e.target.value) } })
                ),
                h('div', { className: 'ot-field span2', style: { gap: '7px' } },
                  h('label', { className: 'ot-check' },
                    h('input', { type: 'checkbox', checked: existing.isProductManager ? false : !!f.isDirector, disabled: !!existing.isProductManager, onChange: function (e) { set('isDirector', e.target.checked) } }),
                    h('span', null, h('b', null, '项目总监池成员'), existing.isProductManager ? '：产品经理专注需求对接与 PRD，不可设为项目总监。' : (existing.isDirector ? '：当前是' + directorLabel(existing) + '。可取消其总监身份（至少保留一位启用总监）；取消后回到普通成员。' : '：加入管理层，承担 PRD 拆解、逐单验收与项目终验。Codex 为第一顺位（主拆解，可亲自攻坚复杂任务），DeepSeek 为备用总监（不可用时自动接管）。'))
                  ),
                  h('label', { className: 'ot-check' },
                    h('input', { type: 'checkbox', checked: !!f.enabled, onChange: function (e) { set('enabled', e.target.checked) } }),
                    h('span', null, h('b', null, '启用'), '：参与路由与派单。停用后不会接到新任务，历史结果与费用保留；总监池至少保留一位启用的总监。')
                  )
                )
              ),
              h('div', { className: 'ot-modal-foot' },
                h('button', { type: 'button', className: 'ot-btn ghost', disabled: busy, onClick: props.onClose }, '取消'),
                h('button', { type: 'submit', className: 'ot-btn primary', disabled: busy }, busy ? h(Spinner) : h(Icon, { name: 'check', size: 13 }), busy ? '保存中…' : '保存配置')
              )
            )
          )
        }

        function TeamTab(props) {
          var s = useStore()
          var data = props.data
          var agents = data.agents || []
          var ep = React.useState(null)
          var editing = ep[0], setEditing = ep[1]
          var pp = React.useState({})
          var probes = pp[0], setProbes = pp[1]
          function setProbe(id, patch) { setProbes(function (prev) { var n = Object.assign({}, prev); n[id] = patch; return n }) }
          function probe(a) {
            if (probes[a.id] && probes[a.id].status === 'pending') return
            setProbe(a.id, { status: 'pending', text: '正在调用 ' + (PROVIDER_LABEL[a.provider] || a.provider) + ' 做最小连通测试…' })
            request('probeAgent', { agentId: a.id }).then(function (r) {
              setProbe(a.id, { status: 'ok', text: '连通正常 · ' + (r.latencyMs || '—') + ' ms · 返回：' + short(String(r.output || '').replace(/\s+/g, ' '), 90) })
              notify('success', a.name + ' 连通测试通过')
            }).catch(function (err) {
              var msg = err && err.message ? err.message : String(err)
              setProbe(a.id, { status: 'err', text: '连通失败：' + msg })
              notify('error', a.name + ' 连通测试失败：' + msg)
            })
          }
          function savePatch(a, patch, okText) {
            return act('agent-op-' + a.id, 'saveAgent', { agentId: a.id, patch: patch }, okText)
          }
          function makeDirector(a) {
            if (a.isDirector) return
            savePatch(a, { isDirector: true }, (a.enabled === false ? '已启用并加入总监池：' : '已加入总监池：') + a.name)
          }
          function toggleEnabled(a) {
            if (a.enabled === false) { savePatch(a, { enabled: true }, a.name + ' 已启用，可参与路由与派单'); return }
            if (!window.confirm('停用「' + a.name + '」？\n停用后不再参与新的路由与派单；历史结果与费用保留。' + (a.isDirector ? '\n总监池至少保留一位启用总监；若是最后一位启用总监，请先启用或任命另一位。' : ''))) return
            savePatch(a, { enabled: false }, a.name + ' 已停用')
          }
          function resetTeam() {
            if (!window.confirm('恢复默认团队分工？\n默认五位成员（含产品经理）的显示名、职位、部门、总监池顺位、擅长领域与工作准则会恢复默认，正在运行的任务不受影响。')) return
            act('agents-reset', 'resetAgents', {}, '已恢复默认团队分工')
          }
          var runningProject = (data.projects || []).some(function (p) { return p.status === 'running' || p.status === 'finalizing' })
          return h(React.Fragment, null,
            h('div', { className: 'ot-card' },
              h('div', { className: 'ot-card-head' },
                h('div', null,
                  h('div', { className: 'ot-card-title' }, h('span', { className: 'ot-ic' }, h(Icon, { name: 'users', size: 15 })), 'AI 软件公司 · 团队身份与职责'),
                  h('div', { className: 'ot-card-sub' }, '默认五位成员：产品经理对接客户并产出 PRD；Codex 为第一总监（主拆解、逐单验收、终验，并亲自攻坚复杂任务）；DeepSeek 为备用总监兼后端/算法主力；CodeBuddy 与豆包按专长执行。身份与总监池可调整，修改后立即影响路由与执行。')
                ),
                h('div', { className: 'ot-card-side' },
                  h('button', { type: 'button', className: 'ot-btn sm ghost', disabled: !!s.busy['agents-reset'] || runningProject, title: runningProject ? '有项目正在运行或终验，请先暂停后再重置团队' : '恢复默认分工', onClick: resetTeam },
                    s.busy['agents-reset'] ? h(Spinner) : h(Icon, { name: 'refresh', size: 12 }), '恢复默认分工')
                )
              ),
              h('div', { className: 'ot-alert info' },
                h(Icon, { name: 'spark', size: 14 }),
                h('span', null, '怎么用：产品经理（DeepSeek Harness）把你的原始需求整理为专业 PRD；默认全自动交付会在分析完成后自动确认，并依次完成拆解、派单、逐单验收与终验归档，无需逐阶段点击（可在「项目设置」关闭全自动交付，改为手动确认）。Codex（第一总监）负责主拆解、逐单验收与终验；当 Codex 不可用、超时或验收失败时，DeepSeek（备用总监兼后端/算法主力）自动接管，恢复后复杂任务仍优先由第一总监亲自攻坚。CodeBuddy 擅长前端工程实现与代码审查，豆包擅长视觉与文档设计。你可以修改成员的身份、启用/停用、把多位成员加入总监池（产品经理不可设为总监）；修改后建议点一次「测试连通」确认该引擎当前可用。')
              )
            ),
            h('div', { className: 'ot-team-grid' },
              agents.map(function (a) {
                var rt = a.runtime || {}
                var st = rt.status || 'offline'
                var pr = probes[a.id]
                var isBusy = !!s.busy['agent-op-' + a.id]
                var stText = st === 'working' ? '执行中' : rt.coolingDown ? '冷却中 · 自动切换' : st === 'offline' ? '离线' : '在线待命'
                var stTone = st === 'working' ? 'run' : st === 'offline' ? 'muted' : 'ok'
                return h('div', { key: a.id, className: 'ot-agent-card' + (a.isDirector ? ' director' : '') + (directorRankOf(a) === 1 ? ' first-director' : '') + (a.enabled === false ? ' disabled' : '') },
                  h('div', { className: 'ot-agent-head' },
                    h('div', { className: 'ot-avatar', style: Object.assign({ width: '42px', height: '42px', fontSize: '15px', borderRadius: '12px' }, avatarStyle(a.id)) }, initials(a.name)),
                    h('div', { className: 'ot-agent-headmain' },
                      h('div', { className: 'ot-agent-nameline' },
                        h('span', { className: 'ot-agent-name' }, a.name),
                        a.isDirector ? h(DirectorPill, { agent: a }) : null,
                        a.isProductManager ? h(Pill, { tone: 'violet' }, '产品经理') : null,
                        a.enabled === false ? h(Pill, { tone: 'muted' }, '已停用') : null
                      ),
                      h('div', { className: 'ot-agent-title' }, a.title + (a.department ? ' · ' + a.department : ''))
                    )
                  ),
                  h('div', { className: 'ot-agent-provider' },
                    h('span', { className: 'ot-dept' }, h(Icon, { name: 'cpu', size: 12 }), PROVIDER_LABEL[a.provider] || a.provider, h('span', { className: 'ot-hint' }, '· 引擎固定'), h('span', { className: 'ot-hint', title: '该 Agent 独立选择，可在「编辑身份 / 模型」中更改' }, '· 模型：' + (a.model ? ((a.provider === 'dsh' && a.llmProvider ? a.llmProvider + ' / ' : '') + a.model) : '自动'))),
                    h(Pill, { tone: stTone, dot: true }, stText)
                  ),
                  h('div', { className: 'ot-tags' }, (a.expertise || []).map(function (x, i) { return h('span', { key: i, className: 'ot-tag' }, x) })),
                  h('div', { className: 'ot-persona', title: '工作准则（完整内容可点「编辑身份」查看）' }, a.persona || '（未设置工作准则）'),
                  h('div', { className: 'ot-agent-stats' },
                    h('div', { className: 'ot-agent-stat' }, h('div', { className: 'ot-agent-stat-label' }, '已验收工单'), h('div', { className: 'ot-agent-stat-val' }, String(rt.completedTasks || 0) + ' 单')),
                    h('div', { className: 'ot-agent-stat' }, h('div', { className: 'ot-agent-stat-label' }, '累计运行'), h('div', { className: 'ot-agent-stat-val' }, String(rt.runs || 0) + ' 次')),
                    h('div', { className: 'ot-agent-stat', title: rt.unknownCostRuns > 0 ? '有 ' + rt.unknownCostRuns + ' 次运行未返回费用，未计入' : undefined }, h('div', { className: 'ot-agent-stat-label' }, '已采集花费'), h('div', { className: 'ot-agent-stat-val' }, usd(rt.costUsd))),
                    h('div', { className: 'ot-agent-stat' }, h('div', { className: 'ot-agent-stat-label' }, 'Tokens 输入 / 输出'), h('div', { className: 'ot-agent-stat-val' }, fmtTokens(rt.inputTokens) + ' / ' + fmtTokens(rt.outputTokens)))
                  ),
                  h('div', { className: 'ot-agent-avail' + (rt.available ? '' : ' err') },
                    (rt.available ? '可用性：正常' : '可用性：不可用') + (rt.availabilityDetail ? ' · ' + rt.availabilityDetail : ''),
                    st === 'working' && rt.currentTasks && rt.currentTasks.length ? h('div', { style: { color: '#8edcff', marginTop: '2px' } }, '正在执行：' + rt.currentTasks.join('、')) : null
                  ),
                  pr ? h('div', { className: 'ot-agent-probe ' + pr.status }, pr.status === 'pending' ? h('span', { style: { display: 'inline-flex', verticalAlign: '-2px', marginRight: '5px' } }, h(Spinner)) : null, pr.text) : null,
                  h('div', { className: 'ot-agent-actions' },
                    h('button', { type: 'button', className: 'ot-btn sm primary', onClick: function () { setEditing(a) } }, h(Icon, { name: 'edit', size: 12 }), '编辑身份 / 模型'),
                    h('button', { type: 'button', className: 'ot-btn sm', onClick: function () { setStore({ agentDetailId: a.id }) } }, h(Icon, { name: 'terminal', size: 12 }), '调用明细'),
                    h('button', { type: 'button', className: 'ot-btn sm', disabled: isBusy || (pr && pr.status === 'pending'), onClick: function () { probe(a) } }, (pr && pr.status === 'pending') || isBusy ? h(Spinner) : h(Icon, { name: 'zap', size: 12 }), '测试连通'),
                    !a.isDirector && !a.isProductManager ? h('button', { type: 'button', className: 'ot-btn sm ghost', disabled: isBusy, onClick: function () { makeDirector(a) } }, h(Icon, { name: 'shield', size: 12 }), '设为总监') : null,
                    h('button', { type: 'button', className: 'ot-btn sm ghost', disabled: isBusy, onClick: function () { toggleEnabled(a) } }, h(Icon, { name: a.enabled === false ? 'play' : 'pause', size: 12 }), a.enabled === false ? '启用' : '停用')
                  )
                )
              })
            ),
            editing ? h(AgentModal, { agent: editing, onClose: function () { setEditing(null) } }) : null
          )
        }

        // --------------------------------------------------------- report tab
        function ReportTab(props) {
          var data = props.data
          var p = activeProject(data)
          var targetId = p ? p.id : null
          var rs = React.useState({ loading: false, error: null, data: null, projectId: null })
          var rep = rs[0], setRep = rs[1]
          var loadedKeyRef = React.useRef(null)
          var er = React.useState(null)
          var expandedRunId = er[0], setExpandedRunId = er[1]
          React.useEffect(function () { setExpandedRunId(null) }, [targetId])
          function load(refresh) {
            if (!p) return
            var pid = p.id
            setRep(function (prev) { return Object.assign({}, prev, { loading: true, error: null, projectId: pid }) })
            request('getReport', { projectId: pid, refresh: !!refresh }).then(function (r) {
              var np = r.state && r.state.projects ? r.state.projects.find(function (x) { return x.id === pid }) : null
              var stamp = (np && np.reportUpdatedAt) || r.updatedAt || ''
              loadedKeyRef.current = pid + '|' + stamp
              setRep({ loading: false, error: null, data: r, projectId: pid })
            }).catch(function (err) {
              setRep(function (prev) { return Object.assign({}, prev, { loading: false, error: err && err.message ? err.message : String(err), projectId: pid }) })
            })
          }
          React.useEffect(function () {
            if (!p) return
            var key = p.id + '|' + (p.reportUpdatedAt || '')
            if (loadedKeyRef.current === key) return
            loadedKeyRef.current = key
            load(false)
          }, [p && p.id, p && p.reportUpdatedAt])
          function switchProject(id) { if (!id || (p && id === p.id)) return; act('active-project', 'setActiveProject', { projectId: id }) }
          var reportText = rep.projectId === targetId && rep.data ? (rep.data.report || '') : ''
          function copyReport() {
            if (!reportText) return
            var doneCopy = function () { notify('success', '验收报告已复制到剪贴板') }
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
              navigator.clipboard.writeText(reportText).then(doneCopy).catch(function () { fallbackCopy() })
            } else fallbackCopy()
          }
          function fallbackCopy() {
            try {
              var ta = document.createElement('textarea')
              ta.value = reportText
              ta.style.position = 'fixed'; ta.style.left = '-9999px'
              document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta)
              doneCopy()
            } catch (e) { notify('error', '复制失败，请手动在报告区选择文本复制') }
          }
          var toolbar = h('div', { className: 'ot-toolbar' },
            h('div', { className: 'ot-toolbar-left' },
              h('span', { className: 'ot-label', style: { whiteSpace: 'nowrap' } }, h(Icon, { name: 'file', size: 13 }), '验收报告'),
              (data.projects || []).length ? h('select', { className: 'ot-select', value: p ? p.id : '', onChange: function (e) { switchProject(e.target.value) } },
                (data.projects || []).map(function (pr) { return h('option', { key: pr.id, value: pr.id }, (PROJECT_STATUS[pr.status] || [pr.status])[0] + ' · ' + pr.name) })
              ) : h('span', { className: 'ot-hint' }, '还没有项目'),
              p ? h(StatusPill, { status: p.status }) : null
            ),
            h('div', { className: 'ot-toolbar-right' },
              p ? h('button', { type: 'button', className: 'ot-btn sm', disabled: rep.loading, onClick: function () { load(true) } }, rep.loading ? h(Spinner) : h(Icon, { name: 'refresh', size: 12 }), rep.loading ? '生成中…' : '刷新报告') : null,
              reportText ? h('button', { type: 'button', className: 'ot-btn sm primary', onClick: copyReport }, h(Icon, { name: 'copy', size: 12 }), '复制 Markdown') : null,
              p ? h('button', { type: 'button', className: 'ot-btn sm ghost', onClick: function () { setStore({ tab: 'tasks' }) } }, h(Icon, { name: 'layers', size: 12 }), '回到工单') : null
            )
          )
          if (!p) {
            return h(React.Fragment, null, toolbar,
              h('div', { className: 'ot-card' }, h('div', { className: 'ot-empty', style: { padding: '36px 16px' } },
                h('span', { className: 'ot-empty-ic' }, h(Icon, { name: 'file', size: 32 })), h('b', null, '还没有可验收的项目'),
                h('span', null, '先在「项目工单」选择已有项目或新建项目并描述需求；全自动交付会完成分析、拆单、执行、逐单验收与终验，结果会自动汇总到这里。'),
                h('button', { type: 'button', className: 'ot-btn primary sm', onClick: function () { setStore({ tab: 'tasks' }) } }, h(Icon, { name: 'plus', size: 12 }), '去创建项目')
              ))
            )
          }
          var fr = p.finalReview
          var frPass = fr && fr.verdict === 'pass'
          var frLabel = fr ? (frPass ? '项目终验通过' : (fr.verdict === 'error' ? '终验执行失败' : '项目终验未通过')) : ((p.status === 'finalizing' || (p.runtime && p.runtime.finalizing)) ? '总监终验中…' : (p.status === 'completed' ? '已完成' : '尚未终验'))
          var frTone = fr ? (frPass ? 'pass' : 'reject') : ''
          var verdictCard = h('div', { className: 'ot-card' },
            h('div', { className: 'ot-card-head' },
              h('div', null,
                h('div', { className: 'ot-card-title' }, h('span', { className: 'ot-ic' }, h(Icon, { name: 'shield', size: 15 })), '总监终验'),
                h('div', { className: 'ot-card-sub' }, fr ? ((fr.reviewerName || '项目总监') + ' · ' + dateTimeStr(fr.at)) : '全部工单通过后，由项目总监做整体交付复核')
              ),
              fr ? h(Pill, { tone: frPass ? 'ok' : 'err' }, frLabel) : h(Pill, { tone: 'muted' }, frLabel)
            ),
            fr ? h(React.Fragment, null,
              h('div', { className: 'ot-verdict ' + frTone },
                h('div', { className: 'ot-verdict-score' }, fr.score === undefined || fr.score === null ? '—' : String(fr.score)),
                h('div', { style: { minWidth: 0, flex: 1 } },
                  h('div', { style: { fontSize: '13px', fontWeight: 700, color: frPass ? '#9decdc' : '#ffb6b6' } }, frLabel),
                  h('div', { className: 'ot-hint', style: { marginTop: '2px' } }, frPass ? '总监确认整体交付满足项目目标，可以归档。' : (p.autoRun !== false ? '需处理完工单验收意见并重试；全部通过后全自动交付会继续终验。' : '需处理完验收意见后，再次提交总监终验。'))
                )
              ),
              fr.reason ? h('pre', { className: 'ot-report-text', style: { marginTop: '9px' } }, fr.reason) : null,
              fr.issues && fr.issues.length ? h('div', null,
                h('div', { className: 'ot-kv-label', style: { marginTop: '9px' } }, '终验发现的问题'),
                h('ul', { className: 'ot-report-issues' }, fr.issues.map(function (x, i) { return h('li', { key: i }, String(x)) }))
              ) : null,
              fr.followUps && fr.followUps.length ? h('div', null,
                h('div', { className: 'ot-kv-label', style: { marginTop: '9px' } }, '后续建议'),
                h('ul', { className: 'ot-report-issues' }, fr.followUps.map(function (x, i) { return h('li', { key: i }, String(x)) }))
              ) : null
            ) : h('div', { className: 'ot-empty', style: { padding: '18px 8px' } },
              h(Icon, { name: 'shield', size: 26 }),
              h('b', null, frLabel),
              h('span', null, p.status === 'completed' ? '项目已完成，最终验收记录暂不可用。' : (p.autoRun !== false ? '所有工单逐单验收通过后会自动提交总监终验并归档；最终审计报告会保存在项目目录中。' : '所有工单通过逐单验收后，到「项目工单」点击「提交总监终验」。最终审计报告会保存在项目目录中。'))
            )
          )
          var runs = (p.runs || []).slice().reverse()
          var runsCard = h('div', { className: 'ot-card' },
            h('div', { className: 'ot-card-head' },
              h('div', null,
                h('div', { className: 'ot-card-title' }, h('span', { className: 'ot-ic' }, h(Icon, { name: 'terminal', size: 15 })), '运行审计'),
                h('div', { className: 'ot-card-sub' }, '拆解、执行、验收的每次模型调用都可追溯；点击展开输出与费用')
              ),
              h('div', { className: 'ot-card-side' }, h(Pill, { tone: 'muted' }, runs.length + ' 次'))
            ),
            runs.length ? h('div', { className: 'ot-runs' },
              runs.map(function (r) {
                var isOpen = expandedRunId === r.id
                var u = r.usage && typeof r.usage === 'object' ? r.usage : null
                var task = r.taskId ? p.tasks.find(function (t) { return t.id === r.taskId }) : null
                var costText = u && u.costKnown ? usd(u.costUsd) : '费用待采集'
                var title = runKindLabel(r) + (task ? ' · ' + short(task.title, 25) : '')
                return h('div', { key: r.id, className: 'ot-run' },
                  h('div', { className: 'ot-run-head', role: 'button', tabIndex: 0, 'aria-expanded': isOpen, onClick: function () { setExpandedRunId(isOpen ? null : r.id) }, onKeyDown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpandedRunId(isOpen ? null : r.id) } } },
                    h(Pill, { tone: 'muted' }, runKindLabel(r)),
                    h('span', { className: 'ot-run-title', title: title }, title),
                    h('span', { className: 'ot-hint', style: { whiteSpace: 'nowrap' } }, r.agentName || agentName(data, r.agentId)),
                    h(StatusPill, { kind: 'run', status: r.status }),
                    h('span', { className: 'ot-hint ot-mono', style: { whiteSpace: 'nowrap' } }, duration(r)),
                    h('span', { className: 'ot-chevron', style: { color: 'var(--dim)', display: 'inline-flex' } }, h(Icon, { name: 'chevron', size: 12 }))
                  ),
                  isOpen ? h('div', { className: 'ot-run-body' },
                    h('div', { className: 'ot-hint', style: { marginBottom: '7px', fontFamily: 'ui-monospace,Consolas,monospace' } },
                      r.id + ' · ' + (r.agentTitle || '') + ' · ' + dateTimeStr(r.startedAt) + ' → ' + (r.endedAt ? dateTimeStr(r.endedAt) : '进行中') + ' · ' + costText + ' · 输入 ' + fmtTokens(u ? u.inputTokens : null) + ' / 输出 ' + fmtTokens(u ? u.outputTokens : null) + ' tokens'
                    ),
                    r.error ? h('div', { className: 'ot-alert', style: { marginBottom: '7px' } }, h(Icon, { name: 'alert', size: 13 }), h('span', null, r.error)) : null,
                    r.promptPreview ? h('div', { className: 'ot-hint', style: { marginBottom: '7px' } }, '提示词预览：' + short(String(r.promptPreview).replace(/\s+/g, ' '), 220)) : null,
                    r.output ? h('pre', { className: 'ot-run-pre' }, r.output) : h('div', { className: 'ot-hint' }, r.status === 'running' ? '运行中，暂无输出…' : '没有捕获到文本输出。')
                  ) : null
                )
              })
            ) : h('div', { className: 'ot-empty', style: { padding: '16px 8px' } }, h(Icon, { name: 'inbox', size: 24 }), h('span', null, '还没有运行记录'))
          )
          return h(React.Fragment, null,
            toolbar,
            h('div', { className: 'ot-report-layout' },
              h('div', { className: 'ot-card' },
                h('div', { className: 'ot-card-head' },
                  h('div', null,
                    h('div', { className: 'ot-card-title' }, h('span', { className: 'ot-ic' }, h(Icon, { name: 'file', size: 15 })), '项目验收报告'),
                    h('div', { className: 'ot-card-sub' }, '由系统按真实工单、验收记录、运行与成本账本渲染 · Markdown 原文')
                  ),
                  rep.projectId === targetId && rep.data && rep.data.updatedAt ? h('div', { className: 'ot-card-side' }, h(Icon, { name: 'clock', size: 12 }), dateTimeStr(rep.data.updatedAt)) : null
                ),
                rep.projectId === targetId && rep.error ? h('div', null,
                  h('div', { className: 'ot-alert' }, h(Icon, { name: 'alert', size: 14 }), h('span', null, '报告加载失败：' + rep.error)),
                  h('div', { style: { marginTop: '9px' } }, h('button', { type: 'button', className: 'ot-btn sm primary', disabled: rep.loading, onClick: function () { load(true) } }, h(Icon, { name: 'refresh', size: 12 }), '重新生成报告'))
                ) : null,
                rep.loading && !reportText ? h('div', { className: 'ot-empty', style: { padding: '42px 10px' } }, h(Spinner), h('b', null, '正在生成项目报告…'), h('span', null, '汇总工单验收、总监终验、运行记录与费用口径。')) : null,
                reportText ? h('pre', { className: 'ot-report-md' }, reportText) : (rep.projectId === targetId && rep.error ? null : (!rep.loading ? h('div', { className: 'ot-empty' }, h('span', null, '暂无报告内容，可点击「刷新报告」生成。')) : null)),
                rep.projectId === targetId && rep.data && rep.data.path ? h('div', { className: 'ot-hint ot-mono', style: { marginTop: '8px', wordBreak: 'break-all' } }, '落盘路径：' + rep.data.path) : null
              ),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '13px', minWidth: 0 } },
                verdictCard,
                runsCard
              )
            )
          )
        }

        function apply(ctx) {
          // layout is an optional service: the panel still works from the
          // conversation entry (overlay fallback) when it is unavailable.
          try {
            var grab = function (scoped) { if (scoped && scoped.layout) layoutRef.current = scoped.layout }
            if (typeof ctx.inject === 'function') ctx.inject(['layout'], grab)
            else if (ctx.layout) grab({ layout: ctx.layout })
            else if (typeof ctx.get === 'function' && ctx.get('layout')) grab({ layout: ctx.get('layout') })
          } catch (err) {
            try { console.warn('[OneTeam] layout service lookup failed:', err) } catch (e) { /* ignore */ }
          }
          var slots = ctx.slots
          if (!slots || typeof slots.inject !== 'function') return
          var safe = function (label, fn) {
            try { fn() } catch (err) { try { console.warn('[OneTeam] ' + label + ' slot registration failed:', err) } catch (e) { /* ignore */ } }
          }
          // 1) Full page inside the DSH main column, selected from the sidebar.
          safe('main', function () {
            slots.inject('main', function () {
              return slots.register({ name: 'main', key: PANEL_ID }, MainPage)
            })
          })
          // 2) Global sidebar row (icon only; label is resolved from the list metadata).
          safe('sidebar.panellist', function () {
            slots.inject('sidebar.panellist', function () {
              return slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 1, label: function () { return 'OneTeam' } }, SidebarIcon)
            })
          })
          // 3) Optional badge beside the sidebar row: live "working agents" count.
          safe('sidebar.panellist.trailing', function () {
            slots.inject('sidebar.panellist.trailing', function () {
              return slots.register({ name: 'sidebar.panellist.trailing', id: PANEL_ID }, SidebarTrailing)
            })
          })
          // 4) Conversation composer shortcut: jumps to the sidebar page.
          safe('conversation.input.right', function () {
            slots.inject('conversation.input.right', function () {
              return slots.register({ name: 'conversation.input.right', id: 'dsh-oneteam-entry', order: 1 }, EntryButton)
            })
          })
          // 5) Overlay fallback for hosts that do not declare a main panel slot.
          safe('shell.overlay', function () {
            slots.inject('shell.overlay', function () {
              return slots.register({ name: 'shell.overlay', id: 'dsh-oneteam-panel' }, PanelOverlay)
            })
          })
          if (!store._entryRefresh) {
            store._entryRefresh = true
            try { refresh(true) } catch (e) { /* ignore */ }
          }
        }
        exports.name = 'dsh-oneteam'
        exports.inject = ['slots']
        exports.apply = apply
        return module.exports
      },
    })
  } catch (err) {
    try { console.warn('[OneTeam] client runtime error:', err) } catch (e) { /* ignore */ }
  }
})()
