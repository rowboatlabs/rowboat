import { ArrowRight, LogIn, Plus } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { RowButton } from '@/components/kit/button'
import { useI18n } from '@/i18n'

export function AddServerDialog({ onClose, onChoose }: {
    onClose: () => void
    onChoose: (kind: 'create' | 'join') => void
}) {
    const { t } = useI18n()
    return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
        <DialogContent>
            <DialogHeader>
                <DialogTitle>{t('addServer.title')}</DialogTitle>
                <DialogDescription>{t('addServer.desc')}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-3 pt-1">
                <RowButton type="button" onClick={() => onChoose('create')}
                    className="group flex items-center gap-4 p-4">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground"><Plus className="size-5" /></span>
                    <span className="min-w-0 flex-1">
                        <span className="block text-base font-semibold">{t('addServer.createTitle')}</span>
                        <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">{t('addServer.createDesc')}</span>
                    </span>
                    <ArrowRight className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
                </RowButton>
                <RowButton type="button" onClick={() => onChoose('join')}
                    className="group flex items-center gap-4 p-4">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><LogIn className="size-5" /></span>
                    <span className="min-w-0 flex-1">
                        <span className="block text-base font-semibold">{t('addServer.joinTitle')}</span>
                        <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">{t('addServer.joinDesc')}</span>
                    </span>
                    <ArrowRight className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
                </RowButton>
            </div>
        </DialogContent>
    </Dialog>
}
