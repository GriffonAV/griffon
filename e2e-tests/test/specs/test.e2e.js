import { $, expect } from '@wdio/globals'

describe('Griffon desktop', () => {
    it('renders the title bar', async () => {
        await expect($('span=Desktop app')).toBeDisplayed()
    })

    it('opens Griffon Scanner from the sidebar after launch', async () => {
        const scanner = await $('aside').$('button=Griffon Scanner')

        await expect(scanner).toBeDisplayed()
        await scanner.click()

        await expect($('h1=Griffon Scanner')).toBeDisplayed()
    })
})
