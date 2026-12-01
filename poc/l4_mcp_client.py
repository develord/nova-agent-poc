"""Couche 4 – Client MCP côté agent.

Il lance le serveur MCP, découvre ses outils, les convertit au format attendu
par l'API Claude, et exécute les appels en y injectant le jeton de l'utilisateur.
"""
import json
import sys
from contextlib import AsyncExitStack

from mcp import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client

from .config import ROOT

HIDDEN_PARAMS = {"auth_token"}   # paramètres que le modèle ne doit jamais voir ni remplir


class MCPTools:
    def __init__(self):
        self._stack = AsyncExitStack()
        self.session: ClientSession | None = None
        self.tools: list[dict] = []

    async def __aenter__(self):
        params = StdioServerParameters(command=sys.executable, args=["-m", "poc.l4_mcp_server"], cwd=str(ROOT))
        read, write = await self._stack.enter_async_context(stdio_client(params))
        self.session = await self._stack.enter_async_context(ClientSession(read, write))
        await self.session.initialize()
        for t in (await self.session.list_tools()).tools:
            schema = json.loads(json.dumps(t.input_schema))
            for p in HIDDEN_PARAMS:
                schema.get("properties", {}).pop(p, None)
                if p in schema.get("required", []):
                    schema["required"].remove(p)
            schema.pop("title", None)
            self.tools.append({"name": t.name, "description": t.description or "", "input_schema": schema})
        return self

    async def __aexit__(self, *exc):
        await self._stack.aclose()

    async def call(self, name: str, args: dict, auth_token: str) -> dict:
        args = {k: v for k, v in args.items() if k not in HIDDEN_PARAMS}   # le modèle ne peut pas forger un jeton
        res = await self.session.call_tool(name, {**args, "auth_token": auth_token})
        text = "".join(getattr(c, "text", "") for c in res.content)
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            data = {"raw": text}
        if res.is_error and "error" not in data:
            data = {"error": text}
        return data
