import { $, expect } from '@wdio/globals'
import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readFile, readlink, realpath, symlink, truncate, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
    beginRequests, cleaner, pluginCommand, pluginResult, plugins, request,
    responses, scan, scanner, scannerReady, template,
} from '../support/daemon.js'

const root = process.env.GRIFFON_E2E_FIXTURES
const fixtureSuite = root ? describe : describe.skip
// These assertions reproduce known product gaps. Opt in on an isolated runner.
const knownFailure = process.env.GRIFFON_E2E_KNOWN_FAILURES === '1' ? it : it.skip
const marker = 'griffon harmless desktop marker'
const invalidPlugin = 'd0c90f71-b15c-4b7d-afb0-033316c871f8'
const runFile = promisify(execFile)

async function file(path, data) {
    await writeFile(path, data)
    return path
}

async function quarantined(path) {
    const outcome = await pluginResult(scanner, 'quarantine', { paths: [path] })
    expect(outcome.processed).toEqual([path])
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    const listing = await pluginResult(scanner, 'q_list')
    const item = listing.quarantined_items.find(({ original_path }) => original_path === path)
    expect(item?.quarantine_name).toMatch(/^\d{8}_\d{6}_[a-f0-9]{16}\.quarantined$/)
    return item.quarantine_name
}

async function withRulesServer(version, rules, operate) {
    const server = createServer((incoming, response) => {
        if (incoming.url === '/manifest.toml') {
            const names = Object.keys(rules).map((name) => `{ filename = '${name}' }`).join(', ')
            response.end(`version = '${version}'\nrelease_date = '2026-01-02'\nrules = [${names}]\n`)
        } else {
            const name = incoming.url.slice(1)
            if (!Object.hasOwn(rules, name)) {
                response.writeHead(404).end()
            } else if (rules[name] === null) {
                response.writeHead(200, { 'Content-Length': '1024', Connection: 'close' })
                response.end('interrupted fixture')
            } else {
                response.end(rules[name])
            }
        }
    })
    await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(18765, '127.0.0.1', resolve)
    })
    try {
        return await operate()
    } finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    }
}

fixtureSuite('Daemon-backed desktop critical paths', () => {
    let workspace

    before(async () => {
        workspace = await mkdtemp(join(await realpath(root), 'spec-'))
        await expect($('aside').$('button=Griffon Scanner')).toBeDisplayed()
        const status = await pluginResult(scanner, 'db_state')
        expect(status.rules_dir).toBe(join(await realpath(root), 'scanner', 'rules'))
        await scannerReady()
    })

    describe('CP2 — Plugin loading and execution', () => {
        it('loads the template and correlates two concurrent plugin commands', async () => {
            const ids = await beginRequests([pluginCommand(template, 'stop'), pluginCommand(scanner, 'check')])
            const replies = await responses(ids)
            expect(replies.map((reply) => reply.request_id)).toEqual(ids)
            expect(replies.every((reply) => reply.ok)).toBe(true)
            expect(JSON.parse(replies[0].output)).toMatchObject({ message: 'ACK LIB1 stop' })
            expect(JSON.parse(replies[1].output)).toMatchObject({ state: 'ready' })
        })

        it('reports explicit errors for missing and invalid plugins', async () => {
            await expect($('aside').$('button=Invalid E2E Plugin')).not.toExist()
            for (const uuid of ['d0c90f71-b15c-4b7d-afb0-033316c871f7', invalidPlugin]) {
                const reply = await request(pluginCommand(uuid, 'stop'))
                expect(reply.message).toMatch(/plugin/i)
                expect(reply.output).toBeUndefined()
            }
        })

        it('returns an error when the fixture runner terminates during a call', async () => {
            const expected = template.replaceAll('-', '')
            const info = (await plugins()).find(({ plugin_uuid }) => Buffer.from(plugin_uuid).toString('hex') === expected)
            expect(info?.status).toBe(true)
            const pid = info.pid
            expect(Number.isInteger(pid) && pid > 1).toBe(true)
            const [args, env] = await Promise.all([
                readFile(`/proc/${pid}/cmdline`, 'utf8'), readFile(`/proc/${pid}/environ`, 'utf8'),
            ])
            expect(args.split('\0')).toContain('/usr/lib/griffon/plugins/libplugin_template.so')
            expect(env.split('\0').includes(`GRIFFON_E2E_FIXTURES=${root}`)).toBe(true)

            process.kill(pid, 'SIGSTOP')
            let ids
            try {
                ids = await beginRequests([pluginCommand(template, 'stop')])
                // Refresh follows the call over the same daemon connection, confirming it was dispatched.
                await plugins()
            } finally {
                process.kill(pid, 'SIGKILL')
            }
            const [reply] = await responses(ids)
            expect(reply.request_id).toBe(ids[0])
            expect(reply.message).toMatch(/runner closed/i)
            expect((await pluginResult(scanner, 'check')).state).toBe('ready')
        })
    })

    describe('CP3 — Antivirus scanning', () => {
        it('detects the harmless marker and leaves a control file undetected', async () => {
            const inputs = await mkdtemp(join(workspace, 'scan-'))
            const match = await file(join(inputs, 'match.txt'), marker)
            const control = await file(join(inputs, 'control.txt'), 'unrelated contents')
            expect(await scan([control])).toMatchObject({ total_scanned: 1, total_threats: 0, total_errors: 0, total_skipped: 0 })
            const report = await scan([inputs])
            expect(report).toMatchObject({ total_scanned: 2, total_threats: 1, total_errors: 0, total_skipped: 0 })
            expect(report.threats).toEqual([expect.objectContaining({ path: match, name: 'desktop_fixture' })])
        })

        it('reports permission errors and oversized file skips', async () => {
            const blocked = await file(join(workspace, 'unreadable.txt'), marker)
            await chmod(blocked, 0o000)
            try {
                expect(await scan([blocked])).toMatchObject({ total_threats: 0, total_errors: 1, total_skipped: 0 })
            } finally {
                await chmod(blocked, 0o600)
            }
            const large = await file(join(workspace, 'large.txt'), marker)
            await truncate(large, 50 * 1024 * 1024 + 1)
            expect(await scan([large])).toMatchObject({ total_threats: 0, total_errors: 1, total_skipped: 1 })
        })

        it('detects a ZIP member within the configured recursion limit', async () => {
            const near = join(workspace, 'depth-5.zip')
            const far = join(workspace, 'depth-6.zip')
            await runFile('python3', ['-c', `
import io, pathlib, sys, zipfile
data = sys.argv[3].encode()
for depth in range(1, 7):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('member.txt' if depth == 1 else 'nested.zip', data)
    data = buffer.getvalue()
    if depth >= 5:
        pathlib.Path(sys.argv[depth - 4]).write_bytes(data)
`, near, far, marker])
            const within = await scan([near])
            expect(within.threats.some(({ path, name }) => path.endsWith('!/member.txt') && name === 'desktop_fixture')).toBe(true)
            const beyond = await scan([far])
            expect(beyond.total_scanned).toBe(6)
            expect(beyond.threats.some(({ path }) => path.endsWith('!/member.txt'))).toBe(false)
        })

        knownFailure('reports a missing target as unscanned', async () => {
            const reply = await request(pluginCommand(scanner, 'scan', { paths: [join(workspace, 'absent.txt')] }))
            const output = JSON.parse(reply.output)
            expect(output.ok === false || output.total_errors > 0 || output.total_skipped > 0).toBe(true)
        })
    })

    describe('CP4 — Quarantine and restoration', () => {
        it('lists and restores a quarantined file byte for byte', async () => {
            const bytes = Buffer.from([0, 3, 10, 128, 255])
            const path = await file(join(workspace, 'roundtrip.bin'), bytes)
            const name = await quarantined(path)
            const restored = await pluginResult(scanner, 'q_restore', { file_name: [name] })
            expect(restored.ok).toBe(true)
            expect(await readFile(path)).toEqual(bytes)
            expect((await pluginResult(scanner, 'q_list')).quarantined_items.some((item) => item.quarantine_name === name)).toBe(false)
        })

        it('preserves the quarantined payload after permission or metadata errors', async () => {
            const dir = await mkdtemp(join(workspace, 'restore-'))
            const path = await file(join(dir, 'sample.txt'), 'quarantine fixture')
            const name = await quarantined(path)
            const quarantineDir = join(root, 'scanner', 'quarantine')
            await chmod(dir, 0o500)
            try {
                const denied = await pluginResult(scanner, 'q_restore', { file_name: [name] })
                expect(denied).toMatchObject({ ok: false, message: expect.stringMatching(/permission denied/i) })
            } finally {
                await chmod(dir, 0o700)
            }
            await file(join(quarantineDir, name.replace(/\.quarantined$/, '.json')), '{ invalid JSON')
            const invalid = await pluginResult(scanner, 'q_restore', { file_name: [name] })
            expect(invalid).toMatchObject({ ok: false, message: expect.stringMatching(/parse manifest/i) })
            await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
            expect(await readFile(join(quarantineDir, name), 'utf8')).toBe('quarantine fixture')
        })

        knownFailure('refuses to overwrite an existing restore destination', async () => {
            const path = await file(join(workspace, 'restore-conflict.txt'), 'quarantined contents')
            const name = await quarantined(path)
            await file(path, 'existing contents')
            const result = await pluginResult(scanner, 'q_restore', { file_name: [name] })
            expect(await readFile(path, 'utf8')).toBe('existing contents')
            expect(result.ok).toBe(false)
            expect((await pluginResult(scanner, 'q_list')).quarantined_items.some((item) => item.quarantine_name === name)).toBe(true)
        })
    })

    describe('CP5 — File cleanup', () => {
        it('honors filters, previews without deleting, and preserves files outside the selection', async () => {
            const cache = join(root, 'home', '.cache')
            const dir = await mkdtemp(join(cache, 'selection-'))
            const selected = await file(join(dir, 'selected.log'), 'selected')
            const unselected = await file(join(dir, 'unselected.log'), 'unselected')
            const filtered = await file(join(dir, 'control.json'), 'filtered')
            const outside = await file(join(workspace, 'outside.log'), 'outside')
            const link = join(dir, 'link.log')
            await symlink(outside, link)

            const params = { paths: [selected, filtered, link], file_types: ['log'] }
            const preview = await pluginResult(cleaner, 'delete_selected', { ...params, dry_run: true })
            expect(preview).toMatchObject({ deleted_count: 1, deleted_bytes: 8 })
            for (const [path, original] of [[selected, 'selected'], [unselected, 'unselected'], [filtered, 'filtered'], [outside, 'outside'], [link, 'outside']]) {
                expect(await readFile(path, 'utf8')).toBe(original)
            }

            const result = await pluginResult(cleaner, 'delete_selected', { ...params, dry_run: false })
            expect(result).toMatchObject({ ok: false, deleted_count: 1, deleted_bytes: 8 })
            expect(result.failed.map(({ path }) => path)).toEqual([filtered, link])
            await expect(readFile(selected)).rejects.toMatchObject({ code: 'ENOENT' })
            for (const [path, original] of [[unselected, 'unselected'], [filtered, 'filtered'], [outside, 'outside'], [link, 'outside']]) {
                expect(await readFile(path, 'utf8')).toBe(original)
            }
            expect(await readlink(link)).toBe(outside)
        })
    })

    describe('CP6 — Detection rule updates', () => {
        const newRule = `rule updated_fixture { strings: $text = "${marker}" condition: $text }`

        async function installRule(version) {
            const output = await withRulesServer(version, { 'other.yar': newRule }, () => pluginResult(scanner, 'db_update'))
            expect(output).toMatchObject({ updated: true, version })
            await scannerReady()
        }

        it('loads a valid downloaded ruleset and detects the fixture using the new rule', async () => {
            await installRule('updated')
            const sample = await file(join(workspace, 'updated-sample.txt'), marker)
            expect((await scan([sample])).threats[0].name).toBe('updated_fixture')
        })

        it('reports a truncated download and keeps the previously usable rules', async () => {
            await installRule('before-interrupted')
            const output = await withRulesServer('interrupted', { 'other.yar': null }, () => pluginResult(scanner, 'db_update'))
            expect(output).toMatchObject({ ok: false, message: expect.stringMatching(/update failed/i) })
            expect((await pluginResult(scanner, 'db_state')).version).toBe('before-interrupted')
            const sample = await file(join(workspace, 'interrupted-sample.txt'), marker)
            expect((await scan([sample])).threats[0].name).toBe('updated_fixture')
        })

        for (const [version, rules] of [
            ['partial', { 'other.yar': 'rule replacement { condition: false }', 'extra.yar': null }],
            ['invalid', { 'other.yar': 'rule malformed {' }],
        ]) {
            knownFailure(`rejects the ${version} update and preserves the installed database`, async () => {
                await installRule(`before-${version}`)
                const base = join(root, 'scanner', 'rules')
                const previous = await readFile(join(base, 'other.yar'))
                try {
                    const output = await withRulesServer(version, rules, () => pluginResult(scanner, 'db_update'))
                    expect(output.ok).toBe(false)
                    expect((await pluginResult(scanner, 'db_state')).version).toBe(`before-${version}`)
                    expect(await readFile(join(base, 'other.yar'))).toEqual(previous)
                    const sample = await file(join(workspace, `failure-${version}.txt`), marker)
                    expect((await scan([sample])).threats[0].name).toBe('updated_fixture')
                } finally {
                    await writeFile(join(base, 'other.yar'), previous)
                }
            })
        }
    })
})
