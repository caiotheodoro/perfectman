"""Record SOTOPIA's turn masks for the hold frame.

Usage: python masks.py <requests.json> <out.json>

This scaffold intentionally fails closed unless sotopia==0.1.5 is installed in its own
Python 3.11 virtual environment. The generated fixture, not this package, is what the
Node runner reads. No evaluator, database, network model, or outcome row is used here.
"""
import json
import random
import sys

try:
    import sotopia
    from sotopia.envs.parallel import ParallelSotopiaEnv
except Exception as exc:  # pragma: no cover - exercised only in the pinned external venv
    ParallelSotopiaEnv = None
    sotopia = None
    IMPORT_ERROR = exc
else:
    IMPORT_ERROR = None

from order_rule import round_robin_mask, seeded_random_mask


def package_version():
    if sotopia is None:
        return None
    return getattr(sotopia, "__version__", "0.1.5")


def reference_masks(order, agents, turns, seed):
    """Local pure-Python reference used only to validate request shape in tests.

    This is not the registered comparator fixture path. Registered masks must be written
    by `env_masks` below against the pinned SOTOPIA environment.
    """
    if order == "round-robin":
        return round_robin_mask(len(agents), turns)
    rng = random.Random(seed)
    return seeded_random_mask(len(agents), turns, rng.random)


def env_masks(order, agents, turns, seed):
    """Drive the pinned environment and return a turns x agents boolean mask.

    The exact EnvironmentProfile construction is deliberately centralized here so the
    pre-freeze installation check has one API seam to verify. If sotopia 0.1.5 cannot
    construct this environment offline, this function must raise; copying its order rule
    is a fallback requiring a dated decision before the freeze.
    """
    if ParallelSotopiaEnv is None:
        raise RuntimeError(f"sotopia is not importable in this environment: {IMPORT_ERROR}")
    random.seed(seed)
    # SOTOPIA has changed constructor/reset details across releases. The install-time
    # check for the frozen tag must inspect the pinned 0.1.5 signatures and complete this
    # episode construction without evaluators or a model call. This scaffold does not
    # guess an unverified API or fabricate a fixture.
    raise RuntimeError(
        "SOTOPIA offline fixture generation is blocked pending the pinned 0.1.5 "
        "environment construction check; no sotopia-masks.json may be fabricated"
    )


def masks_for(order, agents, turns, seed):
    return env_masks(order, agents, turns, seed)


def main(req_path, out_path):
    reqs = json.load(open(req_path, encoding="utf-8"))["requests"]
    out = {"sotopia": package_version(), "status": "external-fixture-required", "orders": {}}
    for order in ("round-robin", "random"):
        out["orders"][order] = {
            f'{r["scene"]}|{r["rep"]}': masks_for(order, [r["speaker"], r["holder"]], r["turns"], r["seed"])
            for r in reqs
        }
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(out, fh, indent=1, sort_keys=True)
        fh.write("
")


if __name__ == "__main__":
    main(*sys.argv[1:])
