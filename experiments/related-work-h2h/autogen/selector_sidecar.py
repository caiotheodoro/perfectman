"""One SelectorGroupChat speaker pick.

stdin: {"modelId", "baseUrl", "seed", "participants":[{"name","description"}], "history":[{"name","text"}]}
stdout: {"picked": "<name>"}

This is a scaffold for the pinned autogen-agentchat==0.7.5 API. It is deliberately not
executed in wave 1: the pre-freeze installation check must verify every constructor and
run signature against the installed packages before any live selector call is made.
"""
import asyncio
import json
import sys

try:
    from autogen_agentchat.agents import BaseChatAgent
    from autogen_agentchat.base import Response
    from autogen_agentchat.messages import TextMessage
    from autogen_agentchat.teams import SelectorGroupChat
    from autogen_ext.models.openai import OpenAIChatCompletionClient
except Exception as exc:  # pragma: no cover - requires the pinned external venv
    BaseChatAgent = object
    Response = None
    TextMessage = None
    SelectorGroupChat = None
    OpenAIChatCompletionClient = None
    IMPORT_ERROR = exc
else:
    IMPORT_ERROR = None

PICKED = []


class Stub(BaseChatAgent):
    """Records that the team chose it; says nothing the scene can see."""

    def __init__(self, name, description):
        if BaseChatAgent is object:
            return
        super().__init__(name=name, description=description)

    @property
    def produced_message_types(self):
        return (TextMessage,)

    async def on_messages(self, messages, cancellation_token):
        PICKED.append(self.name)
        return Response(chat_message=TextMessage(content="(picked)", source=self.name))

    async def on_reset(self, cancellation_token):
        return None


async def main():
    if IMPORT_ERROR is not None:
        raise RuntimeError(f"pinned AutoGen packages are not installed: {IMPORT_ERROR}")
    req = json.load(sys.stdin)
    client = OpenAIChatCompletionClient(
        model=req["modelId"],
        base_url=req["baseUrl"],
        api_key="local",
        model_info={
            "vision": False,
            "function_calling": False,
            "json_output": False,
            "family": "unknown",
            "structured_output": False,
        },
        temperature=0.7,
        top_p=0.95,
        seed=req["seed"],
    )
    team = SelectorGroupChat(
        [Stub(p["name"], p["description"]) for p in req["participants"]],
        model_client=client,
        allow_repeated_speaker=True,
        max_turns=1,
    )
    history = [TextMessage(content=m["text"], source=m["name"]) for m in req["history"]]
    await team.run(task=history or "The scene opens.")
    print(json.dumps({"picked": PICKED[0] if PICKED else None}))


if __name__ == "__main__":
    asyncio.run(main())
