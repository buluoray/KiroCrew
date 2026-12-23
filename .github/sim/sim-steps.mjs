// The #53041 check, shared by the iOS Simulator run (sim-run.mjs, Appium) and the
// local proof (local-run.mjs, Playwright): Zoom Level 150% with no reload,
// portrait -> landscape -> portrait, then the keyboard once in a chat.
// `d` is a small adapter: url, exec(fn, ...args), execAsync(fn), click(sel),
// type(sel, text), enter(), rotate('LANDSCAPE'|'PORTRAIT'), shot(path).
import { writeFileSync } from 'node:fs'

const sleep = ms => new Promise(r => setTimeout(r, ms))

const readPage = () => {
  const vv = window.visualViewport
  const ae = document.activeElement
  let saved
  try { saved = localStorage.getItem('kc-viewport-scale') } catch (e) { saved = 'unreadable: ' + e }
  return {
    scale: vv ? Math.round(vv.scale * 1000) / 1000 : null,
    vvWidth: vv ? Math.round(vv.width) : null, vvHeight: vv ? Math.round(vv.height) : null,
    innerWidth, innerHeight,
    orientation: (screen.orientation && screen.orientation.type) || String(window.orientation),
    meta: document.querySelector('meta[name="viewport"]')?.getAttribute('content'),
    saved,
    path: location.pathname,
    title: document.title,
    signedOut: /Sign in again|Session expired/i.test(document.body ? document.body.innerText : ''),
    zoomInput: !!document.querySelector('input[aria-label="Zoom Level"]'),
    noReloadMarker: window.__simMarker === 'set-before-zoom',
    metaWrites: (window.__simMetaLog || []).length,
    focused: ae ? ae.tagName : null,
  }
}

export async function runSteps(d, BASE, token, OUT) {
  const results = { steps: [] }
  let n = 0
  const step = async (name, wait = 2500) => {
    await sleep(wait)
    const r = await d.exec(readPage)
    results.steps.push({ name, ...r })
    await d.shot(`${OUT}/${String(++n).padStart(2, '0')}-${name}.png`)
    console.log(name, JSON.stringify(r))
    return r
  }
  // Wait for a condition in the page; on timeout save a picture and stop with its words.
  const until = async (what, fn, secs = 30) => {
    for (let i = 0; i < secs; i++) {
      if (await d.exec(fn).catch(() => false)) return
      await sleep(1000)
    }
    await step(`stuck-${what}`, 0)
    throw new Error(`STOP at ${what}`)
  }
  const fail = (msg) => { throw new Error(msg) }

  try {
    // The sign-in link is good for a few minutes, so it is the first thing opened.
    await d.url(`${BASE}/?token=${encodeURIComponent(token)}`)
    await until('sign-in', () => document.readyState === 'complete' && !!document.querySelector('#root'))
    const signIn = await step('signed-in', 3000)
    if (signIn.signedOut) fail('STOP: the sign-in link did not sign Safari in')
    // Skip the first-run tour so the settings page is reachable.
    // A synchronous XHR: run 6's executeAsync fetch was rejected on the simulator.
    const put = await d.exec(() => {
      try {
        const x = new XMLHttpRequest()
        x.open('PUT', '/api/config/theme', false)
        x.setRequestHeader('Content-Type', 'application/json')
        x.setRequestHeader('X-Requested-With', 'XMLHttpRequest')
        x.send(JSON.stringify({ import_onboarded: true, onboarded: true }))
        return { status: x.status, body: String(x.responseText).slice(0, 200) }
      } catch (e) { return { status: -1, body: String(e && e.message || e).slice(0, 200) } }
    })
    if (!put || put.status !== 200) fail(`STOP: PUT /api/config/theme answered ${put && put.status}: ${put && put.body}`)

    await d.url(`${BASE}/settings/display/appearance`)
    await until('settings', () => !!document.querySelector('input[aria-label="Zoom Level"]'))
    // A marker that only survives if the page does not reload, and a log of meta writes.
    await d.exec(() => {
      window.__simMarker = 'set-before-zoom'
      window.__simMetaLog = []
      const meta = document.querySelector('meta[name="viewport"]')
      new MutationObserver(() => window.__simMetaLog.push(meta.getAttribute('content'))).observe(meta, { attributes: true })
      document.querySelector('input[aria-label="Zoom Level"]').scrollIntoView({ block: 'center' })
    })
    await step('portrait-100')

    await d.type('input[aria-label="Zoom Level"]', '150')
    await d.enter()
    await d.exec(() => { document.activeElement && document.activeElement.blur(); document.querySelector('input[aria-label="Zoom Level"]')?.scrollIntoView({ block: 'center' }) })
    const at150 = await step('portrait-150', 3000)

    await d.rotate('LANDSCAPE')
    const land = await step('landscape-150', 3500)
    await d.rotate('PORTRAIT')
    const back = await step('portrait-150-after-rotation', 3500)

    // Keyboard once, in a chat composer.
    await d.url(`${BASE}/chat`)
    await until('chat', () => !!document.querySelector('textarea'))
    await d.exec(() => { window.__simMarker = 'set-before-zoom' })
    await step('chat-150')
    await d.click('textarea')
    const kb = await step('portrait-150-keyboard-open', 3000)
    await d.exec(() => document.activeElement && document.activeElement.blur())
    const closed = await step('portrait-150-keyboard-closed', 3000)

    const near = (a, b) => a != null && Math.abs(a - b) < 0.02
    results.verdict = {
      appliedWithNoReload: near(at150.scale, 1.5) && at150.noReloadMarker && at150.saved === '150',
      heldInLandscape: near(land.scale, 1.5),
      heldBackInPortrait: near(back.scale, 1.5),
      keyboardOpened: kb.focused === 'TEXTAREA' && kb.vvHeight < closed.vvHeight - 100,
      scaleWithKeyboard: kb.scale,
      scaleAfterKeyboard: closed.scale,
      metaWritesDuringRotation: back.metaWrites - at150.metaWrites,
    }
    console.log('VERDICT', JSON.stringify(results.verdict))
  } catch (e) {
    results.error = String((e && e.stack) || e)
    console.log('ERROR', results.error)
    await d.shot(`${OUT}/99-error.png`).catch(() => {})
  } finally {
    writeFileSync(`${OUT}/result.json`, JSON.stringify(results, null, 2))
  }
  return results
}
