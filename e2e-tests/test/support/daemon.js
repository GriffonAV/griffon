import { browser } from '@wdio/globals'

export const scanner = 'a75fcda4-4e8d-4988-b524-8bbd9ce09aeb'
export const cleaner = '123e4567-e23b-12d3-a456-426614174000'
export const template = 'd0c90f71-b15c-4b7d-afb0-033316c871f9'

// Every operation enters through the Tauri window and waits for its daemon event.
export async function beginRequests(commands) {
    return browser.execute(async (requests) => {
        const { core, event } = window.__TAURI__
        const pending = window.griffonE2eRequests ??= new Map()
        return Promise.all(requests.map(async ({ command, args, eventName }) => {
            let id
            do {
                id = crypto.getRandomValues(new Uint32Array(1))[0]
            } while (pending.has(id))

            let finish
            const response = new Promise((resolve) => { finish = resolve })
            const listeners = []
            let finished = false
            const settled = (payload) => {
                if (finished) return
                finished = true
                clearTimeout(timer)
                for (const unsubscribe of listeners) unsubscribe()
                finish(payload)
            }
            const timer = setTimeout(() => settled({ request_id: id, error: 'Timed out waiting for daemon reply' }), 10000)
            pending.set(id, response)
            try {
                for (const name of [eventName, 'plugin-error']) {
                    const unsubscribe = await event.listen(name, ({ payload }) => {
                        if (payload.request_id === id) settled(payload)
                    })
                    listeners.push(unsubscribe)
                }
                await core.invoke(command, { ...args, requestId: id })
            } catch (error) {
                settled({ request_id: id, error: String(error) })
            }
            return id
        }))
    }, commands)
}

export async function responses(ids) {
    return browser.execute(async (requestIds) => Promise.all(requestIds.map(async (id) => {
        const result = await window.griffonE2eRequests.get(id)
        window.griffonE2eRequests.delete(id)
        return result
    })), ids)
}

export function pluginCommand(pluginUuid, fnName, params = {}) {
    return {
        command: 'call_plugin', eventName: 'plugin-call-result',
        args: { pluginUuid, fnName, args: [JSON.stringify(params)] },
    }
}

export async function request(command) {
    const [result] = await responses(await beginRequests([command]))
    if (result.error) throw new Error(result.error)
    return result
}

export async function plugins() {
    return (await request({ command: 'refresh_plugin', eventName: 'plugins-updated', args: {} })).plugins
}

export async function pluginResult(uuid, name, params) {
    const result = await request(pluginCommand(uuid, name, params))
    if (typeof result.output !== 'string') throw new Error(result.message ?? 'Expected plugin output')
    if (!result.ok) throw new Error(result.output)
    return JSON.parse(result.output)
}

export async function scannerReady() {
    await browser.waitUntil(async () => (await pluginResult(scanner, 'check')).state === 'ready', {
        timeout: 10000, timeoutMsg: 'The scanner engine did not load the fixture rules',
    })
}

export function scan(paths) {
    return pluginResult(scanner, 'scan', { paths, archive: true, folder: true, threading: 'off' })
}
