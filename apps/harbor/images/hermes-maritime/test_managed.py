"""managed.py's model configuration for a ChatGPT sign-in (2026-12-22). Runs where ruamel and dotenv are installed."""
import sys
import tempfile
import types
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
try:
    import managed
except ImportError:  # ruamel.yaml / python-dotenv absent: the image has them
    managed = None


@unittest.skipIf(managed is None, "ruamel.yaml and python-dotenv are not installed")
class ChatGptSignIn(unittest.TestCase):
    def setUp(self):
        self.home = Path(tempfile.mkdtemp())
        self.bundle = Path(tempfile.mkdtemp())
        (self.bundle / "rowboat-platform").mkdir()
        (self.bundle / "rowboat-spaces").mkdir()
        self.env = {"ROWBOAT_URL": "https://org", "ROWBOAT_AGENT_KEY": "rbk", "ROWBOAT_HOME_CHANNEL": "c"}
        codex = types.ModuleType("hermes_cli.codex_models")
        codex.DEFAULT_CODEX_MODELS = ["gpt-curated"]
        codex.get_codex_model_ids = lambda access_token=None, base_url=None: ["gpt-live"] if access_token else []
        auth = types.ModuleType("hermes_cli.auth")
        auth.resolve_codex_runtime_credentials = lambda: {"api_key": "tok", "base_url": managed.CODEX_BASE_URL}
        sys.modules.update({"hermes_cli": types.ModuleType("hermes_cli"), "hermes_cli.codex_models": codex, "hermes_cli.auth": auth})

    def tearDown(self):
        for name in ("hermes_cli", "hermes_cli.codex_models", "hermes_cli.auth"):
            sys.modules.pop(name, None)

    def model(self):
        from ruamel.yaml import YAML
        return dict(YAML().load(self.home / "config.yaml")["model"])

    def configure(self, **env):
        managed.configure(self.home, {**self.env, **env}, bundle=self.bundle)

    def test_switches_a_gateway_hermes_to_codex_on_the_account_model(self):
        self.configure(ROWBOAT_LLM_PROVIDER="rowboat", ROWBOAT_LLM_BASE_URL="https://gw/v1", ROWBOAT_LLM_MODEL="Auto", OPENROUTER_API_KEY="rbg")
        self.assertEqual(self.model(), {"provider": "openrouter", "base_url": "https://gw/v1", "default": "Auto"})
        self.configure(ROWBOAT_LLM_PROVIDER="chatgpt", ROWBOAT_LLM_MODEL="")
        self.assertEqual(self.model(), {"provider": "openai-codex", "base_url": "https://chatgpt.com/backend-api/codex", "default": "gpt-live"})

    def test_keeps_a_codex_model_already_chosen_across_boots_and_takes_one_harbor_names(self):
        self.configure(ROWBOAT_LLM_PROVIDER="chatgpt")
        from ruamel.yaml import YAML
        cfg = YAML().load(self.home / "config.yaml")
        cfg["model"]["default"] = "gpt-picked"
        YAML().dump(cfg, self.home / "config.yaml")
        self.configure(ROWBOAT_LLM_PROVIDER="chatgpt")
        self.assertEqual(self.model()["default"], "gpt-picked")
        self.configure(ROWBOAT_LLM_PROVIDER="chatgpt", ROWBOAT_LLM_MODEL="gpt-named")
        self.assertEqual(self.model()["default"], "gpt-named")

    def test_falls_back_to_the_curated_first_when_the_account_cannot_be_read(self):
        sys.modules["hermes_cli.auth"].resolve_codex_runtime_credentials = lambda: (_ for _ in ()).throw(RuntimeError("no sign-in"))
        self.configure(ROWBOAT_LLM_PROVIDER="chatgpt")
        self.assertEqual(self.model()["default"], "gpt-curated")

    def test_an_unknown_provider_leaves_the_model_alone(self):
        self.configure(ROWBOAT_LLM_PROVIDER="rowboat", ROWBOAT_LLM_BASE_URL="https://gw/v1", ROWBOAT_LLM_MODEL="Auto")
        self.configure(ROWBOAT_LLM_PROVIDER="something-new")
        self.assertEqual(self.model()["provider"], "openrouter")


if __name__ == "__main__":
    unittest.main()
