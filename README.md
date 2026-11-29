# Experiment Isolation

[![CI](https://img.shields.io/github/actions/workflow/status/pranavk429/experiment-isolation/ci.yml?branch=master&label=CI)](.github/workflows/ci.yml)
[![Python 3.9+](https://img.shields.io/badge/python-3.9%2B-3776AB?logo=python&logoColor=white)](pyproject.toml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Agent Skills](https://img.shields.io/badge/Agent_Skills-compatible-6e5494)](skills/experiment-isolation/SKILL.md)

Pre-launch audience collision detection, HMAC-gated mutual exclusion, and post-launch overlap verification for Flagsmith experiments. It ships as a self-contained Agent Skill, a zero-dependency Python CLI, and a self-hosted Flagsmith 2.291.0 lab.

**Demo video (unlisted):** https://youtu.be/laYkc6MRsj0

```console
$ experiment-isolation audit --env "$DEV_ENV_KEY" --samples 500 --threshold 0.05 --out audit.json
audit: 2 experiment(s), 1 collision(s), sample=500, verdict=collision -> audit.json
$ echo $?
10

$ experiment-isolation plan --audit audit.json --out plan.json
plan: feasible=True, 2 audience change(s), width=50, token=iso-4a8e91c2, before_jaccard=1.0 -> plan.json

$ experiment-isolation apply --plan plan.json --approve iso-00000000 --out apply.json
refused: Approval token does not match this plan; nothing was changed
$ echo $?
10

$ experiment-isolation apply --plan plan.json --approve iso-4a8e91c2 --out apply.json
apply: 2 experiment(s) running; steps=6; segments created=2 reused=0; pass=True -> apply.json

$ experiment-isolation verify --plan plan.json --samples 500 --workers 2 --out verify.json
verify: before=1.0 after=0.0 pass=True sample=500 -> verify.json

$ experiment-isolation receipt --audit audit.json --plan plan.json --apply apply.json --verify verify.json --out receipt.json
receipt: before=collision after=isolated pass=True -> receipt.json
$ python3 skills/experiment-isolation/scripts/token_count.py receipt.json
121
```

The `experiment-isolation` command above is the installed entry point (`pip install -e .`). The portable skill wrapper in [How to use it](#how-to-use-it) needs no install.

## Before and after

[<img src="docs/assets/dashboard-after.png" width="820" alt="Dashboard after isolation: the before matrix shows 100% overlap and the before/after cards show 100% to 0%">](docs/assets/dashboard-after.png)

The matrix is the before snapshot; the before/after cards show the change from 100% to 0%. See the [before-isolation screenshot](docs/assets/dashboard-before.png) for the starting state.

The dashboard reads `audit.json`, `receipt.json`, and `verify.json` from the lab directory. The evidence panel shows the in-engine `ceil(chars/4)` receipt estimate (106); the measured `o200k_base` count for the same receipt is 121. See [docs/token-count.md](docs/token-count.md) for the three token scopes.

<img src="docs/assets/storefront.png" width="720" alt="Storefront evaluating a synthetic US mobile identity through the Flagsmith Edge API">

## The problem

Running two or more experiments against overlapping audiences contaminates every readout. A user enrolled in both a pricing banner test and an onboarding tip test sees two treatments at once, so you cannot tell which change caused the lift. Flagsmith makes this easy to do by accident:

- **Single-segment limit (`MAX_AUDIENCE_SEGMENTS = 1`):** an experiment audience references at most one segment ID.
- **No percentage splits in audiences:** Flagsmith rejects audience segments containing `PERCENTAGE_SPLIT` rules.
- **Immutable started audiences:** audiences cannot be edited while `experiment_rollout.enabled` is true, and once an experiment reaches `running` or `paused`, its audience is locked. Pausing does not unlock it.

Experiment Isolation works before launch, while the experiments are still drafts. It keeps the original targeting rules, splits the shared audience into non-overlapping bucket ranges, and proves the result with a fresh sample.

## How it works

| Step | What it does | Exit codes |
|---|---|---|
| **Audit** | Samples a deterministic cohort (`country`, `platform`, `flagsmith_experiment_bucket` in `0..99` via `sha256(identifier)[0:8] % 100`), persists traits with `flagsmith evaluate --persist --json`, reads live Flagsmith enrollment, projects draft eligibility from segment rules, and builds the pairwise N-way Jaccard and multi-exposure matrix. | `0` clear, `10` collision |
| **Plan** | Partitions colliding draft components into disjoint, equal-width contiguous ranges across `0..99` (up to `--max-concurrent 4`, at least `--min-bucket-width 5`). Because each audience holds one segment, it extracts the draft's non-bucket targeting rules (for example `us_mobile`: `country = US AND platform = mobile`) and composes them with the bucket range into `exp_iso_<slug>_<lo>_<hi>`. Read-only. | `0` feasible, `10` infeasible |
| **Apply** | Re-derives the HMAC approval token over the plan content, refuses edited plans or a wrong token, then runs `disable rollout -> patch audience -> read-back verify -> start` for each draft. | `0` success, `10` refusal |
| **Verify** | Re-evaluates the paired 500-identity cohort against live Flagsmith Edge flags and proves `after_jaccard == 0.0`. | `0` pass, `10` residual overlap |
| **Receipt** | Writes a compact JSON record with the before/after state, change count, token estimates, remaining collisions, and rollback references. | `0` |
| **Rollback** | Restores still-draft experiments in place. For experiments that already started, Flagsmith rejects audience mutations, so it pauses/deletes the started experiment and recreates a `[rollback]` draft, reporting `requires_recreate: true` instead of claiming a live revert. | `0` |

## Quickstart

### Option A: run the self-hosted lab

Prerequisites: Docker with Compose v2, Python 3.9+, the [Flagsmith CLI](https://docs.flagsmith.com/integrating-with-flagsmith/CLI) on `PATH` (or `FLAGSMITH_BIN`), and ports `8010`, `8011`, `8020`, `8022` free.

```sh
git clone https://github.com/pranavk429/experiment-isolation.git
cd experiment-isolation
make lab
```

`make lab` starts Flagsmith 2.291.0 with Postgres and the task processor, bootstraps the project, seeds two colliding `us_mobile` drafts (`pricing_banner` and `onboarding_tip`), runs the first audit, and serves the storefront and overlap dashboard.

| Service | URL |
|---|---|
| Flagsmith | http://localhost:8010 |
| Storefront | http://localhost:8020 |
| Overlap dashboard | http://localhost:8022 |

Run the full approval-gated loop:

```sh
make lab-demo
```

Restore the clean 100% collision baseline for another take:

```sh
make lab-reset
```

The lab traffic is synthetic and clearly labeled. See [lab/README.md](lab/README.md) for ports, the admin login, reset, and cleanup.

### Option B: use the Agent Skill

The skill folder is standalone. The engine is bundled under `skills/experiment-isolation/scripts/engine/`, so it runs from any directory without an external checkout.

```sh
mkdir -p ~/.claude/skills
cp -R skills/experiment-isolation ~/.claude/skills/

export FLAGSMITH_API_URL="http://localhost:8010"
export FLAGSMITH_API_KEY="<admin-api-key>"
export DEV_ENV_KEY="<environment-key>"
export FLAGSMITH_PROJECT="1"

bash ~/.claude/skills/experiment-isolation/scripts/check_env.sh
```

Use `~/.codex/skills` for Codex. The skill needs Python 3.9+ only; the core engine has no third-party runtime dependencies.

## How to use it

The commands below use the portable skill wrapper. From the repository root, replace the path with `bash skills/experiment-isolation/scripts/run.sh`.

### 1. Audit the environment

```sh
bash ~/.claude/skills/experiment-isolation/scripts/run.sh audit \
  --env "$DEV_ENV_KEY" --samples 500 --threshold 0.05 --out audit.json
```

Exit `10` means a collision was found. Read `verdict`, `collisions`, and the `jaccard`/`shared` fields, then continue to the plan.

### 2. Plan the split

```sh
bash ~/.claude/skills/experiment-isolation/scripts/run.sh plan \
  --audit audit.json --out plan.json
```

The plan shows the 0-99 bucket ranges, the audience changes, the rollback references, and an `approval_token` such as `iso-4a8e91c2`. Exit `10` means the plan is infeasible, including when a draft collides with a running or paused experiment. Stop there.

### 3. Apply with human approval

```sh
bash ~/.claude/skills/experiment-isolation/scripts/run.sh apply \
  --plan plan.json --approve "iso-4a8e91c2" --out apply.json
```

The token is tied to the exact plan. A wrong or edited token exits `10` with zero writes. Apply disables each rollout before patching the audience, reads it back, then starts the experiment.

### 4. Verify the result

```sh
bash ~/.claude/skills/experiment-isolation/scripts/run.sh verify \
  --plan plan.json --samples 500 --workers 2 --out verify.json
```

Success is exit `0`, `pass: true`, and every pair isolated. By default verify re-evaluates the paired 500-identity cohort against live flags; pass `--sample-prefix` for a fresh uncached prefix.

### 5. Write the receipt

```sh
bash ~/.claude/skills/experiment-isolation/scripts/run.sh receipt \
  --audit audit.json --plan plan.json --apply apply.json --verify verify.json \
  --out receipt.json
```

The measured 2-way receipt is 121 tokens with `o200k_base` (120 with `cl100k_base`). The `SKILL.md` body is 1,210 tokens. The receipt's `token_count` block uses the dependency-free `ceil(chars/4)` estimate (106 for the same 2-way receipt); `token_count.py` prints the measured value.

### 6. Roll back if needed

```sh
bash ~/.claude/skills/experiment-isolation/scripts/run.sh rollback \
  --apply apply.json --out rollback.json
```

If `rollback.json` reports `requires_recreate: true`, the started experiment was deleted and recreated as a draft. Do not claim a live in-place revert.

## How Flagsmith is used

Everything runs against a real Flagsmith 2.291.0 instance. The lab starts Flagsmith with Postgres, the task processor, and experimentation enabled, and creates the warehouse connection that Flagsmith requires before experiments can run.

| Flagsmith surface | How this project uses it |
|---|---|
| **Experiments** | `GET /api/v1/environments/{env_key}/experiments/` to discover non-completed experiments; `PATCH .../experiments/{id}/rollout/` to disable the rollout and patch the audience; `POST .../experiments/{id}/start/` to start a draft. |
| **Segments** | Reads the original audience segment (for example `us_mobile`) and creates composed segments such as `exp_iso_us_mobile_0_49` and `exp_iso_us_mobile_50_99` with `flagsmith_experiment_bucket` range rules. |
| **Edge API** | `POST /api/v1/identities/` with `X-Environment-Key` to persist synthetic traits and evaluate flags; `GET` for read-back. |
| **Flagsmith CLI** | `flagsmith evaluate --persist --json` persists `country`, `platform`, and `flagsmith_experiment_bucket` and evaluates flags without putting credentials in command `argv`. |
| **Management API** | `Authorization: Api-Key` for structured reads and writes, pagination, strict HTTP status checks, secret redaction, and read-back verification. |
| **Self-hosted Flagsmith** | Docker Compose runs Flagsmith 2.291.0, Postgres 15.5, and the task processor on ports `8010` and `8011`. |
| **Warehouse connection** | The lab bootstraps the Postgres warehouse connection through `/api/v1/environments/{env_key}/warehouse-connections/` because experimentation needs it. |

| Flagsmith experiments | Flagsmith segments |
|---|---|
| <img src="docs/assets/flagsmith-experiments.png" width="480" alt="Two Flagsmith experiments running after apply"> | <img src="docs/assets/flagsmith-segments.png" width="480" alt="Composed Flagsmith segments for the two bucket ranges"> |

### Why the workaround exists

Flagsmith has no native mutual exclusion or experiment layers. An audience holds one segment, cannot change while the rollout is enabled, and cannot change on a running or paused experiment. A native audience-conflict check, experiment layers, or a pause-and-retarget operation would remove most of the need for this workaround.

## Safety model

- **Local-only guard:** `Config.load()` rejects non-localhost `FLAGSMITH_API_URL` targets unless `ISO_ALLOW_REMOTE=1` is explicitly set. `audit` and `plan` never mutate experiments, segments, rollouts, or status; audit persists synthetic traits only.
- **HMAC plan binding:** `plan` computes an 8-hex confirmation token (`iso-<8 hex>`) via HMAC-SHA256 keyed by the admin key over the environment, project, threshold, planned segments, audience changes, and restore snapshot. `apply` validates with `hmac.compare_digest` and refuses tampered plans, mismatched environments, or non-draft targets with zero writes.
- **Exit codes:** `0` success/clear, `10` gate refusal (collision, infeasible plan, invalid token, non-draft target, or failed verify), `20` config/CLI/HTTP error. Keys and tokens are redacted from messages and `apply-failure.json`.
- **Honest rollback:** still-draft experiments restore in place (`live_restore: true`). Started experiments are recreated as drafts with `requires_recreate: true` (`live_restore: false`); created segments are deleted only when every experiment rollback succeeds.
- **Compact receipt:** receipts target `<= 125` tokens. The 2-way receipt is measured at 121 `o200k_base` / 120 `cl100k_base`; the 3-way receipt is 123 / 122. See [docs/token-count.md](docs/token-count.md).

## Limitations

- **Synthetic sampling:** `audit` and `verify` evaluate a deterministic 50/30/20 cohort (`US mobile`, `GB mobile`, `US desktop`; default 500 samples, max 5000). Overlap verdicts depend on sample size, and synthetic identities persist unless `--cleanup` is passed. By default verify re-evaluates the paired 500-identity cohort; use `--sample-prefix` for a fresh prefix.
- **Projected vs. measured drafts:** Flagsmith emits `metadata.experiment.in_experiment` only once an experiment is running, so audit marks draft eligibility as `projected` from segment rules while verify measures live enrollment after apply starts them.
- **Pre-launch only:** running or paused experiments are refused. Isolating an already-running collision requires completing or deleting and recreating the experiment.
- **Bucket uniformity and scope:** `flagsmith_experiment_bucket` is uniform across identifiers rather than stratified by subgroup. The tool verifies audience isolation, not statistical lift or a winning variant.

## Tests and validation

```sh
make test        # 116 pytest tests across engine, lab, and skill
make lint        # ruff check across engine, scripts, lab, seed, tests
make validate    # 42 skill packaging and contract tests
```

The suite covers the engine, the lab seeder and storefront, and the standalone skill contract. All three `quick_validate.py` checks pass.

## Repository layout

| Path | Contents |
|---|---|
| `skills/experiment-isolation/` | Agent Skill (`SKILL.md`, `references/`), portable wrapper scripts (`run.sh`, `check_env.sh`, `token_count.py`), and the bundled stdlib `scripts/engine/` package. |
| `engine/` | Root `engine/__init__.py` shim pointing `python3 -m engine.cli` from the repo root to the bundled engine. |
| `lab/` | Self-hosted Track 3 lab (`docker-compose.yml`, `bootstrap.py`, `seed/`, `storefront/`, `dashboard/`, `run.sh`, [lab/README.md](lab/README.md)). |
| `seed/` | `demo_seed.py` wrapper delegating to `engine.seed` for draft collision seeding. |
| `tests/` | Offline pytest engine/regression suite, lab storefront/seed suite, and unittest skill contract suite. |
| `docs/` | [Token-count methodology](docs/token-count.md) and verified UI screenshots (`docs/assets/`). |
| `pyproject.toml` | Zero-dependency package metadata (`experiment-isolation` entry point), pytest, and ruff config. |
| `Makefile` | Targets for `test`, `lint`, `validate`, `lab`, `lab-demo`, and `lab-reset`. |

## License & acknowledgments

Released under the [MIT License](LICENSE).

Built for ToggleWars 2026 using self-hosted [Flagsmith](https://github.com/Flagsmith/flagsmith), the Flagsmith CLI, and the [Agent Skills](https://agentskills.io/) specification. Lab traffic and sampled identities are synthetic.
