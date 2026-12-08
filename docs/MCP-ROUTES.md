# Other ways to connect Postman to Kiro

The default is the MCP panel with browser sign-in; that is Route A in [SETUP.md](../SETUP.md) step 10. Use one of these only if Route A does not work for you.

### Route B: Kiro Powers

Use this if Route A fails or you prefer the Powers catalog. Open the Powers view in Kiro, find the Postman power, and click Install. Authorize in the browser the same way, then run the "List my Postman workspaces." test from Route A.

Use one route at a time. If you installed the power and the workspace server is also on, turn one of them off in the MCP panel so Kiro does not offer two sets of Postman tools.

### Route C: API key from an environment variable (fallback)

Use this only if browser sign-in cannot work for you, for example on a locked-down network or on a Postman account in the EU region (the EU server accepts API keys only).

The rule: **the key lives in an environment variable and nowhere else.** Never paste it into `mcp.json`, into a prompt, into chat, or into any file in this folder. Anything in this folder can end up in a commit.

1. In Postman, open your account Settings, go to the API keys section, and generate a key.
2. Put it in an environment variable in the terminal you will start Kiro from.

   macOS and Linux (the key is not echoed and does not land in your shell history):

   ```bash
   printf "Postman API key: " && read -s POSTMAN_API_KEY && export POSTMAN_API_KEY && echo
   ```

   Windows PowerShell:

   ```powershell
   $k = Read-Host -AsSecureString "Postman API key"
   $env:POSTMAN_API_KEY = [System.Net.NetworkCredential]::new("", $k).Password
   ```

3. In Kiro's settings, search for "Mcp Approved Env Vars" and add `POSTMAN_API_KEY`. Kiro only expands variables you approve.
4. In `.kiro/settings/mcp.json`, find the entry whose `url` is `https://mcp.postman.com/minimal` and add a `headers` entry that names the variable. Do not type the key:

   ```json
   "headers": {
     "Authorization": "Bearer ${POSTMAN_API_KEY}"
   }
   ```

   Mind the comma after the `url` line. On an EU account, also change the `url` to the EU address of the Postman MCP server (see the Postman MCP documentation for the exact address).
5. Quit Kiro completely, then start it from the same terminal so it inherits the variable: `kiro .`
6. Run the "List my Postman workspaces." test from Route A in [SETUP.md](../SETUP.md).

If you end up with the key in a file by accident, delete it from the file and revoke the key in Postman, then generate a new one.
