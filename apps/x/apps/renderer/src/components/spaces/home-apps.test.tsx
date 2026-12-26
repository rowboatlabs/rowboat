import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/kit/tooltip'
import { HomeAppsButton } from './home-apps'

describe('Your apps in Home’s header', () => {
    it('is a button by name, and opens the apps', () => {
        const onOpen = vi.fn()
        render(<TooltipProvider><HomeAppsButton onOpen={onOpen} /></TooltipProvider>)
        fireEvent.click(screen.getByRole('button', { name: 'Your apps' }))
        expect(onOpen).toHaveBeenCalledTimes(1)
    })
})
