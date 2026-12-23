// iOS Simulator run for #53041 (Mobile Safari through Appium XCUITest).
// Runs on a GitHub macOS runner from a temporary workflow in a fork, never in the PR.
// The gateway is started HERE, after the Appium session is up: the first session
// builds WebDriverAgent for minutes, and the gateway's sign-in link is short-lived.
// Usage: node sim-run.mjs <out-dir> <udid> <gateway-home>
import { remote } from 'webdriverio'
import { spawn } from 'node:child_process'
import { mkdirSync, createWriteStream } from 'node:fs'
import { runSteps } from './sim-steps.mjs'

const [OUT, UDID, GWHOME] = process.argv.slice(2)
mkdirSync(OUT, { recursive: true })
mkdirSync(`${GWHOME}/h`, { recursive: true })
mkdirSync(`${GWHOME}/kc`, { recursive: true })

const driver = await remote({
  hostname: '127.0.0.1', port: 4723, path: '/', logLevel: 'warn', connectionRetryTimeout: 900000,
  capabilities: {
    platformName: 'iOS', browserName: 'Safari',
    'appium:automationName': 'XCUITest', 'appium:udid': UDID,
    'appium:wdaLaunchTimeout': 900000, 'appium:wdaConnectionTimeout': 900000,
    'appium:newCommandTimeout': 600, 'appium:webviewConnectTimeout': 60000,
  },
})
console.log('appium session up', new Date().toISOString())

// Start the gateway now and read its ready line; the line carries the token,
// so it is never printed and never written to the uploaded log.
const gw = spawn('python', ['-m', 'kiro_crew', 'gateway', '--port', '7931', '--json-ready'], {
  env: { ...process.env, HOME: `${GWHOME}/h`, KIROCREW_HOME: `${GWHOME}/kc`, PYTHONUNBUFFERED: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
const log = createWriteStream(`${OUT}/gateway.log`)
const ready = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('STOP: no KIROCREW_READY line in 900 s')), 900000)
  // The ready line may come on either stream.
  const lines = () => {
    let buf = ''
    return chunk => {
      buf += chunk
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1)
        const m = line.match(/^KIROCREW_READY:(\{.*\})$/)
        if (m) { clearTimeout(timer); resolve(JSON.parse(m[1])) } else log.write(line + '\n')
      }
    }
  }
  gw.stdout.on('data', lines())
  gw.stderr.on('data', lines())
  gw.on('exit', code => reject(new Error(`STOP: gateway exited with ${code}`)))
})
console.log('gateway ready', new Date().toISOString())

const d = {
  url: u => driver.url(u),
  exec: (fn, ...a) => driver.execute(fn, ...a),
  execAsync: fn => driver.executeAsync(fn),
  click: async sel => (await driver.$(sel)).click(),
  type: async (sel, text) => { const el = await driver.$(sel); await el.click(); await el.clearValue(); await el.setValue(text) },
  enter: () => driver.keys(['Enter']),
  rotate: o => driver.setOrientation(o),
  shot: p => driver.saveScreenshot(p),
}
const results = await runSteps(d, `http://127.0.0.1:${ready.port}`, ready.token, OUT)
await driver.deleteSession().catch(() => {})
gw.kill('SIGTERM')
process.exit(results.error ? 1 : 0)
