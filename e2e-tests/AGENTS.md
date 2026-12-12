## End-to-end tests (WebdriverIO v10)

- Docs: https://webdriver.io/llms.txt - fetch the relevant page as Markdown (append `.md`) before using an API you are not sure about. Do not use APIs from WebdriverIO v8 or older.
- Config: `wdio.conf.js`. Specs: `test/specs/**/*.e2e.js`.
- Run from the repository root with `just test-e2e`. The release GUI and daemon must already be available.
- Run a single spec with `npm --prefix e2e-tests run wdio -- --spec test/specs/test.e2e.js`.
- The Desktop E2E job runs `run-on-ci.sh` on a disposable runner. It provisions the daemon, test plugins and fixture storage. `critical-paths.e2e.js` requires that fixture environment.
- Set `GRIFFON_E2E_KNOWN_FAILURES=1` in the fixture environment to enable the assertions for known product gaps.
- Tests are async: always `await` commands, e.g. `await $('button').click()`. Never use the removed sync mode.
- Prefer user-facing selectors: accessibility name or text (`$('aria/Submit')`, `$('button=Submit')`), then `data-testid`. Avoid XPath and generated CSS classes.
- Rely on auto-waiting and `expect-webdriverio` matchers (`await expect($('h1')).toHaveText('Welcome')`) instead of `browser.pause()`.
- To explore the app or verify a selector, use the `wdio-mcp` MCP server.
- To drive the app from the shell, follow `.agents/skills/wdio-session/SKILL.md` (`npx wdio session`).
- When a test fails, read the DevTools trace in `test-results/` (see `transcript.md`) before changing code.
