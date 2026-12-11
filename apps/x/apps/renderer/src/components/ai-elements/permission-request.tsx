"use client";

import { Button, IconButton, RowButton, TextButton } from "@/components/kit/button";
import { ButtonGroup } from "@/components/kit/button-group";
import { Card } from "@/components/kit/card";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/kit/dropdown-menu";
import { cn } from "@/lib/utils";
import { CheckIcon, ChevronDownIcon, ShieldQuestionIcon, XIcon } from "lucide-react";
import { useState, type ComponentProps, type ReactNode } from "react";
import { quietRowContainerClass, quietRowGlyphSlotClass } from "@/components/ai-elements/tool";
import { ToolCallPart } from "@x/shared/dist/message.js";
import { ToolPermissionMetadata } from "@x/shared/dist/runs.js";
import z from "zod";
import { Reveal } from "@/components/kit/reveal";

export type PermissionRequestProps = ComponentProps<"div"> & {
  toolCall: z.infer<typeof ToolCallPart>;
  onApprove?: () => void;
  onApproveSession?: () => void;
  onApproveAlways?: () => void;
  onDeny?: () => void;
  isProcessing?: boolean;
  response?: 'approve' | 'deny' | null;
  permission?: z.infer<typeof ToolPermissionMetadata>;
};

const fileActionLabels: Record<string, string> = {
  read: "Read",
  list: "List",
  search: "Search",
  write: "Write to",
  delete: "Delete",
};

const truncateMiddle = (value: string, max = 64): string => {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, max - 1).trim()}…`;
};

const DetailSection = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="min-w-0">
    <p className="mb-0.5 text-sm text-muted-foreground">
      {label}
    </p>
    <pre className="whitespace-pre-wrap break-all font-mono text-sm text-muted-foreground">
      {children}
    </pre>
  </div>
);

export const PermissionRequest = ({
  className,
  toolCall,
  onApprove,
  onApproveSession,
  onApproveAlways,
  onDeny,
  isProcessing = false,
  response = null,
  permission,
  ...props
}: PermissionRequestProps) => {
  // Extract command from arguments if it's executeCommand
  const command = permission?.kind === "command" || toolCall.toolName === "executeCommand"
    ? (typeof toolCall.arguments === "object" && toolCall.arguments !== null && "command" in toolCall.arguments
        ? String(toolCall.arguments.command)
        : JSON.stringify(toolCall.arguments))
    : null;
  const filePermission = permission?.kind === "file" ? permission : null;
  const externalAction =
    permission?.kind === "composio"
      ? { label: "Composio action", detail: `${permission.toolSlug} (${permission.toolkitSlug})` }
      : permission?.kind === "mcp"
        ? {
            label: "MCP tool",
            detail: permission.serverName
              ? `${permission.toolName} on ${permission.serverName}`
              : permission.toolName,
          }
        : null;

  const isResponded = response !== null;
  const isApproved = response === 'approve';

  // Scope actions ("Allow for Session"/"Always Allow") render only when the
  // caller wires them: the legacy code-mode path persists grants, but the
  // turns path has no grant persistence yet and must not show dead buttons.
  const hasScopeActions =
    Boolean(onApproveSession || onApproveAlways) &&
    Boolean(command || filePermission);

  // Once a response is chosen the ask collapses to a quiet one-line row;
  // clicking it re-expands the request details.
  const [expanded, setExpanded] = useState(false);

  // One-line ask: "Run `npm test`?" / "Write to `~/notes/plan.md`?"
  const summary: ReactNode = command ? (
    <>Run <code className="rounded-xs bg-muted px-1 py-px font-mono text-sm">{truncateMiddle(command)}</code>?</>
  ) : filePermission ? (
    <>
      {fileActionLabels[filePermission.operation] ?? filePermission.operation}{" "}
      <code className="rounded-xs bg-muted px-1 py-px font-mono text-sm">
        {truncateMiddle(filePermission.paths[0] ?? filePermission.pathPrefix)}
      </code>
      {filePermission.paths.length > 1 && ` +${filePermission.paths.length - 1} more`}?
    </>
  ) : externalAction ? (
    <>Use <code className="rounded-xs bg-muted px-1 py-px font-mono text-sm">{truncateMiddle(externalAction.detail)}</code>?</>
  ) : (
    <>Run <code className="rounded-xs bg-muted px-1 py-px font-mono text-sm">{toolCall.toolName}</code>?</>
  );

  const details = (
    <div className="flex flex-col gap-2">
      {command && <DetailSection label="Command">{command}</DetailSection>}
      {filePermission && (
        <>
          <DetailSection label={`Path${filePermission.paths.length === 1 ? "" : "s"}`}>
            {filePermission.paths.join("\n")}
          </DetailSection>
          <DetailSection label="Approval scope">{filePermission.pathPrefix}</DetailSection>
        </>
      )}
      {externalAction && <DetailSection label={externalAction.label}>{externalAction.detail}</DetailSection>}
      {!command && !filePermission && toolCall.arguments != null && (
        <DetailSection label="Arguments">{JSON.stringify(toolCall.arguments, null, 2)}</DetailSection>
      )}
    </div>
  );

  if (isResponded) {
    return (
      <div className={cn(quietRowContainerClass, className)} {...props}>
        <RowButton
          type="button"
          onClick={() => setExpanded((v) => !v)}
          data-reveal-host=""
          className="-mx-1.5 flex cursor-pointer items-center gap-2 px-1.5 py-[3px] text-sm leading-5"
        >
          <span className={quietRowGlyphSlotClass}>
            {!isApproved && <span className="size-1.5 rounded-full bg-destructive" />}
          </span>
          <span className="shrink-0 font-medium text-muted-foreground">
            {isApproved ? "Allowed" : "Denied"}
          </span>
          <span className="min-w-0 truncate text-muted-foreground">{summary}</span>
          <Reveal asChild shown={expanded}>
            <ChevronDownIcon
              className={cn(
                "ml-auto size-3 shrink-0 text-muted-foreground/50 transition-[opacity,transform]",
                expanded && "rotate-180",
              )}
            />
          </Reveal>
        </RowButton>
        {expanded && <div className="my-1 ml-[2.5px] border-l-2 border-border pl-3">{details}</div>}
      </div>
    );
  }

  return (
    <Card
      tone="warning"
      size="sm"
      className={cn(
        "my-1 w-full text-sm",
        className
      )}
      {...props}
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <ShieldQuestionIcon className="size-3.5 shrink-0 text-warning" />
        <TextButton
          type="button"
          variant="inherit"
          onClick={() => setExpanded((v) => !v)}
          className="min-w-0 flex-1 cursor-pointer truncate"
          tooltip="Show request details"
        >
          {summary}
        </TextButton>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ButtonGroup>
            <Button
              variant="default"
              size="sm"
              pill
              onClick={onApprove}
              disabled={isProcessing}
            >
              <CheckIcon />
              Allow
            </Button>
            {hasScopeActions && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    label="More ways to allow"
                    variant="default"
                    round
                    disabled={isProcessing}
                  >
                    <ChevronDownIcon className="size-3" />
                  </IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={onApproveSession}>
                    Allow for Session
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onApproveAlways}>
                    Always Allow
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </ButtonGroup>
          <Button
            variant="destructive-ghost"
            size="sm"
            pill
            onClick={onDeny}
            disabled={isProcessing}
          >
            <XIcon />
            Deny
          </Button>
        </div>
      </div>
      {expanded && <div className="mt-2 border-t pt-2">{details}</div>}
    </Card>
  );
};
