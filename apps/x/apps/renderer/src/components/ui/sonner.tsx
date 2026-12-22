import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { useTheme } from "@/contexts/theme-context"

const Toaster = ({ ...props }: ToasterProps) => {
  // Without this, sonner defaults to its light theme: our inline vars keep
  // the background/title correct in dark mode, but the description falls
  // back to sonner's hardcoded light-theme gray — dark text on dark bg.
  const { resolvedTheme } = useTheme()
  return (
    <Sonner
      theme={resolvedTheme}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      // Sonner styles toast parts with attribute selectors that outrank plain
      // utility classes, hence the trailing-! (important) utilities.
      toastOptions={{
        classNames: {
          // Only sonner's own toasts get this frame: a custom one (toast.custom, the
          // notify card, 2026-12-10) brings its own, and two would draw a box in a box.
          toast:
            "data-[styled=true]:bg-popover/90! data-[styled=true]:backdrop-blur-xl! data-[styled=true]:text-popover-foreground! data-[styled=true]:border-border/60! data-[styled=true]:rounded-xl! data-[styled=true]:shadow-xl! data-[styled=true]:gap-3! data-[styled=true]:p-4!",
          closeButton:
            "size-6! rounded-full! bg-popover! border-border! text-muted-foreground! shadow-md! hover:text-foreground! hover:bg-muted! transition-colors! [&>svg]:size-3.5!",
          description: "text-muted-foreground! leading-relaxed! mt-0.5!",
          actionButton:
            "bg-primary! text-primary-foreground! rounded-md! font-medium! px-3! transition-colors! hover:bg-primary/85!",
          cancelButton:
            "bg-transparent! text-muted-foreground! border! border-solid! border-border! rounded-md! transition-colors! hover:bg-muted! hover:text-foreground!",
        },
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
          // Sonner pins the close button to the toast's top-LEFT corner in
          // LTR (only RTL flips it); these vars mirror it to the top-right.
          "--toast-close-button-start": "unset",
          "--toast-close-button-end": "0",
          "--toast-close-button-transform": "translate(35%, -35%)",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
