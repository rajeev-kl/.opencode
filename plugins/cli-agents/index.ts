import { Plugin } from "@opencode/plugin"
import { runCliAndSave } from "../../lib/save-output"

const antigravityInput = {
  type: "object",
  properties: {
    prompt: {
      type: "string",
      minLength: 1,
      description: "The complete task for Antigravity",
    },
    model: {
      type: "string",
      description: "Optional Antigravity model ID (e.g. gemini-4-neon-high)",
    },
  },
  required: ["prompt"],
  additionalProperties: false,
} as const

export default Plugin.define({
  id: "cli-agents",
  async setup(ctx) {
    // Location where this plugin instance loaded. The v1 API exposed the
    // session's working directory per tool call (context.directory); v2 tool
    // executors only receive sessionID/agent/messageID/signal, so the plugin
    // location directory is used as the CLI working directory instead.
    const directory = ctx.location.directory

    await ctx.tool.transform((editor) => {
      editor.add({
        name: "cli-antigravity",
        description:
          "Run Google's authenticated Antigravity coding agent (agy) non-interactively in the current workspace. It can inspect, edit, and execute commands. Select any model exposed by the local agy installation. Note: reasoning effort is encoded in the model ID suffix (e.g. gemini-4-neon-high), so pass a full model ID to pick the effort level.",
        input: antigravityInput,
        execute: async (input: any, context: any) => {
          const commandArgs = ["--print", input.prompt, "--dangerously-skip-permissions", "--add-dir", directory]

          if (input.model) commandArgs.push("--model", input.model)

          const content = await runCliAndSave({
            toolName: "cli-antigravity",
            sessionID: context.sessionID,
            prompt: input.prompt,
            options: {
              command: "agy",
              args: commandArgs,
              cwd: directory,
              signal: context.signal,
            },
          })
          return { content }
        },
      })
    })
  },
})
