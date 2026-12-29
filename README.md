# Flatkey: DeepSeek, Kimi, GLM and Qwen for Chat

Use DeepSeek, Kimi, GLM, Qwen, MiniMax, Gemini and Grok models in VS Code's own chat and agent mode, with one API key. You need no Copilot plan and no GitHub sign-in. You pay Flatkey for the tokens you use.

[Flatkey](https://flatkey.ai) is an AI infrastructure platform with one API key for AI models and tools: images (Nano Banana 3, GPT Image 2.6), video (Seedance 2.5, Kling 4.0, Wan 3.0) and text (Gemini, DeepSeek, Qwen, Kimi, GLM). This extension uses the chat models. For images and videos, use the same account with the [Flatkey MCP server](https://github.com/flatkey-ai/flatkey-mcp).

![The model list in the chat of VS Code, with DeepSeek V4.1 Flash 1214 chosen](media/store/models.png)

## Get started

Open the Command Palette (**Ctrl+Shift+P**, on a Mac **Cmd+Shift+P**) and run these three commands:

1. **Flatkey: Create an API Key** opens the Flatkey console in your browser. Sign up, add credit and create a key.
2. **Flatkey: Paste API Key** asks for the key, checks it and stores it.
3. **Flatkey: Open Chat** starts a chat with DeepSeek V4.1 Flash 1214. You can choose another model below the message box. The first time, it asks whether VS Code should always start with Flatkey.

You need VS Code 1.121 or newer.

## What you get

- **All chat models of your key in one list.** Each model shows what it costs per million tokens.
- **Agent mode.** The model reads your files, edits them and runs commands with VS Code's own tools, and VS Code asks for your permission as usual.
- **Screenshots.** Paste or attach a PNG, JPEG, WebP or GIF picture and ask about it. DeepSeek V4.1 Flash, GLM 5.4, Kimi K3.1 Pro, Qwen4 Max, MiniMax M4 and Gemini 4 read pictures, among others. DeepSeek V4 Pro and V4 Flash read text only.
- **A choice of how long the model thinks.** For the DeepSeek V4 models you choose **Off**, **Low**, **High** or **Max**. GLM 5.4 always thinks, so there you choose **Low**, **High** or **Max**.
- **Long conversations.** A request can hold 200,000 tokens. You can raise the limit for models that read more.
- **Errors that say what to do.** You see at once if the key is wrong, the balance is empty or a model is busy.

![The details of DeepSeek V4.1 Flash 1214: price, thinking choice and context](media/store/details.png)

## Prices

US dollars per million tokens, read on December 24, 2026:

| Model | Input | Input from the cache | Output |
| --- | --- | --- | --- |
| DeepSeek V4.1 Flash 1214 | $0.12 | $0.0024 | $0.48 |
| DeepSeek V4 Pro | $0.528 | $0.0176 | $1.584 |
| GLM 5.4 | $1.12 | $0.208 | $3.52 |
| Qwen4 Max | $1.20 | $0.06 | $3.60 |
| Kimi K3.1 Pro | $2.00 | $0.20 | $10.00 |

The two DeepSeek models cost twice as much from 01:00 to 04:00 and from 06:00 to 10:00 UTC, Monday to Friday, except on Chinese public holidays.

The add-on shows the current prices. You also find them on [flatkey.ai/models](https://flatkey.ai/models?utm_source=vscode&utm_medium=plugin&utm_campaign=own_vscode).

## Good to know

- **Always start with Flatkey:** each time you open VS Code, its chat goes back to GitHub Copilot, which asks for a GitHub account. If you choose to always start with Flatkey, **Flatkey: Open Chat** turns off `chat.defaultToCopilotHarness` and `chat.editor.preferCopilotHarness` in your settings.
- **New key:** run **Flatkey: Paste API Key** again. The new key replaces the old one.
- **Titles and commit messages:** VS Code may offer to "Set BYOK utility models". To let your Flatkey model write them, set `chat.byokUtilityModelDefault` to **Main Agent Model**.
- **Remote windows:** over SSH, in WSL, in a container or in a codespace, models with your own key work only in a chat of the type **Local** (you see the type below the message box). **Flatkey: Open Chat** starts one.
- **Copilot Business and Enterprise:** your organization can switch off models with your own key.
- **Not included:** suggestions while you type.

## Settings

| Setting | What it does |
| --- | --- |
| `flatkey.contextLimit` | The largest number of tokens one request may use, the answer included. The default is 200,000. |
| `flatkey.showAllModels` | Shows every chat model your key can call, not only those in the public price list. |

## Where your data goes

The add-on sends your messages, the files and tool results that belong to them, and your key to Flatkey's API at `router.flatkey.ai`. It reads the public price list from `flatkey.ai` without the key. It sends nothing else and has no telemetry. VS Code keeps the key in its secret storage. Read Flatkey's [privacy policy](https://flatkey.ai/privacy).

## Em português

Use modelos DeepSeek, Kimi, GLM, Qwen, MiniMax, Gemini e Grok no chat e no modo agente do VS Code com uma única chave de API, sem plano do Copilot e sem login no GitHub. Você paga pelos tokens que usa, com Pix ou cartão. Modelos como o DeepSeek V4.1 Flash também leem suas capturas de tela. Os comandos e as mensagens da extensão aparecem em português quando o VS Code está em português.

1. **Flatkey: Criar uma chave de API** abre o console da Flatkey no navegador.
2. **Flatkey: Colar chave de API** verifica e guarda a chave.
3. **Flatkey: Abrir chat** começa uma conversa.

## Help

Write to [support@flatkey.ai](mailto:support@flatkey.ai) or open an [issue](https://github.com/flatkey-ai/flatkey-vscode/issues).

Flatkey makes this add-on. It is not affiliated with Microsoft, GitHub or the makers of the models.
