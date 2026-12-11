# CLI discovery references

The desktop assistant follows Orca's CLI names and launch arguments in `shared/agent-launch/catalog/tui-agent-config`, `src/main/acp/launch/acp-launch-registry.ts`, and each provider's `*-acp-launch-spec.ts`. ACP session opening and permission replies follow `src/main/acp/session/start/acp-structured-handshake.ts` and `src/main/acp/protocol/acp-permission-requests.ts`. The Claude and Codex transports reference `src/main/claude/claude-stream-json-connection.ts` and `src/main/codex/structured/threads/codex-structured-thread-open.ts`. [Orca source and license](https://github.com/stablyai/orca/blob/main/LICENSE)

Antigravity CLI discovery and MCP permission handling reference `platform.mjs` and `index.mjs` from Magpie's installed `@magpie-community/opencode-antigravity-bridge` 0.9.3, copyright (c) 2026 DylanLIiii, under the MIT License printed below. [Antigravity Bridge source and license](https://github.com/DylanLIiii/opencode-antigravity-bridge/blob/main/LICENSE)

Windows `.cmd` escaping is adapted from the bridge's `platform.mjs` and node-cross-spawn, copyright (c) 2018 Made With MOXY Lda, also under the MIT License below.

## Orca

The React renderer in `app/renderer-orca` adapts the following modules from [Orca commit c5f421ae](https://github.com/stablyai/orca/tree/c5f421aef6fcb909e84f80da743354408e8ea6a6/src/renderer/src). `src/Shell.tsx` adapts `components/sidebar/SidebarContentViewport.tsx`, `components/sidebar/SidebarSectionHeader.tsx`, `components/native-chat/NativeChatSurface.tsx`, `components/native-chat/composer/controls/NativeChatComposerPrimaryButton.tsx`, and `components/right-sidebar/layout/right-sidebar-panel-card.tsx`. `src/lib/class-names.ts` and `src/components/ui/button.tsx` use the corresponding Orca utilities and button variants. The left and right panel layouts follow `components/sidebar/index.tsx` and `components/right-sidebar/RightSidebar.tsx`. The theme uses color tokens from `assets/main.css`. [Renderer and icon notices](renderer-orca/NOTICE.md)

MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
