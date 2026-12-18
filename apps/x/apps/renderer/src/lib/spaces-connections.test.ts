import { describe, expect, it } from 'vitest'
import { refusalText } from './spaces-connections'

// The rest of the panel's rules are tested with them in spaces-client
// (connection-display.test.ts, 2026-12-12, #1465).

describe('refusalText', () => {
    it('shows Harbor’s refusal as it was worded, without the desktop’s IPC wrapper', () => {
        expect(refusalText(new Error('Issue created needs team_id'), 'Could not save')).toBe('Issue created needs team_id')
        expect(refusalText(new Error("Error invoking remote method 'spaces:updateSpaceConnection': SpacesRequestError: Issue created needs team_id"), 'Could not save'))
            .toBe('Issue created needs team_id')
        expect(refusalText('nope', 'Could not save')).toBe('Could not save')
    })
})
