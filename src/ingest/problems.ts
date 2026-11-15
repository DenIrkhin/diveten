/**
 * The kind of a parser problem: its reason's text before the first `:`, trimmed, so reasons that
 * differ only in their printed numbers group together. The ingest CLI's diagnostics line and the
 * admin status page both use it.
 */
export function problemKind(reason: string): string {
  return reason.split(":")[0].trim();
}
