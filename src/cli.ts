#!/usr/bin/env node
/**
 * The `zelio` entry. Node prints an ExperimentalWarning the moment `node:sqlite`
 * is linked, which happens before any statement of a module that imports it
 * runs, so the filter has to be installed here and the CLI loaded afterwards
 * with a dynamic import. Every other warning still prints.
 */
const emitWarning = process.emitWarning.bind(process);

process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const options = rest[0];
  const type =
    typeof options === "string"
      ? options
      : ((options as { type?: string } | undefined)?.type ??
        (warning instanceof Error ? warning.name : undefined));
  const message = typeof warning === "string" ? warning : warning.message;
  if (type === "ExperimentalWarning" && message.includes("SQLite")) return;
  (emitWarning as (...args: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

await import("./cli-main.js");
