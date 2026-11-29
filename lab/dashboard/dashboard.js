(function () {
  "use strict";

  var state = { audit: null, receipt: null, verify: null, source: "audit.json" };

  function $(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value === null || value === undefined ? "" : value).replace(/[&<>"']/g, function (char) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }

  function pct(value) {
    if (value === null || value === undefined || isNaN(Number(value))) { return "—"; }
    return (Math.round(Number(value) * 1000) / 10) + "%";
  }

  function number(value) {
    if (value === null || value === undefined || isNaN(Number(value))) { return "—"; }
    return Number(value).toLocaleString();
  }

  function pairKey(a, b) {
    var left = String(a);
    var right = String(b);
    return left < right ? left + "|" + right : right + "|" + left;
  }

  function fetchJson(path, required) {
    return fetch(path, { cache: "no-store" }).then(function (response) {
      if (!response.ok) { throw new Error(path + ": HTTP " + response.status); }
      return response.json();
    }).catch(function (error) {
      if (required) { throw error; }
      return null;
    });
  }

  function setLoading(loading) {
    var button = $("refresh");
    button.disabled = loading;
    button.textContent = loading ? "Loading…" : "Refresh";
    var main = $("main");
    if (main) { main.setAttribute("aria-busy", loading ? "true" : "false"); }
  }

  function derive() {
    var audit = state.audit || {};
    var experiments = Array.isArray(audit.experiments) ? audit.experiments : [];
    var overlaps = Array.isArray(audit.overlaps) ? audit.overlaps : [];
    var threshold = Number(audit.threshold);
    if (isNaN(threshold)) { threshold = 0.05; }

    var maxJaccard = 0;
    overlaps.forEach(function (overlap) {
      var value = Number(overlap.jaccard);
      if (!isNaN(value) && value > maxJaccard) { maxJaccard = value; }
    });

    var collisionPairs = [];
    if (Array.isArray(audit.collisions) && audit.collisions.length) {
      collisionPairs = audit.collisions.map(function (pair) { return [pair[0], pair[1]]; });
    } else {
      overlaps.forEach(function (overlap) {
        var value = Number(overlap.jaccard);
        if (String(overlap.verdict || "").toLowerCase() === "collision" || (value > 0 && value >= threshold)) {
          collisionPairs.push([overlap.a, overlap.b]);
        }
      });
    }

    var collisionKeys = {};
    var collisionIds = {};
    collisionPairs.forEach(function (pair) {
      collisionKeys[pairKey(pair[0], pair[1])] = true;
      collisionIds[String(pair[0])] = true;
      collisionIds[String(pair[1])] = true;
    });

    var verdict = String(audit.verdict || "").toLowerCase();
    if (!verdict) {
      verdict = collisionPairs.length || (maxJaccard > 0 && maxJaccard >= threshold) ? "collision" : "isolated";
    }
    if (verdict !== "collision" && verdict !== "isolated") { verdict = "isolated"; }

    // Receipt/verify describe the state AFTER apply. The audit stays the
    // before-snapshot for the matrix, but the hero should show the current
    // measured state once evidence exists.
    var afterEvidence = null;
    if (state.receipt && state.receipt.after && state.receipt.after.max_jaccard !== undefined) {
      afterEvidence = {
        maxJaccard: Number(state.receipt.after.max_jaccard),
        verdict: String(state.receipt.after.verdict || "").toLowerCase() || "isolated",
        source: "receipt.json"
      };
    } else if (state.verify && state.verify.after_jaccard !== undefined) {
      afterEvidence = {
        maxJaccard: Number(state.verify.after_jaccard),
        verdict: (Number(state.verify.after_jaccard) > 0 && Number(state.verify.after_jaccard) >= threshold) ? "collision" : "isolated",
        source: "verify.json"
      };
    }
    if (afterEvidence && afterEvidence.verdict !== "collision" && afterEvidence.verdict !== "isolated") {
      afterEvidence.verdict = (afterEvidence.maxJaccard > 0 && afterEvidence.maxJaccard >= threshold) ? "collision" : "isolated";
    }
    var displayJaccard = afterEvidence ? afterEvidence.maxJaccard : maxJaccard;
    var displayVerdict = afterEvidence ? afterEvidence.verdict : verdict;
    var displayIsCollision = displayVerdict === "collision";

    function overlapFor(a, b) {
      var key = pairKey(a, b);
      for (var index = 0; index < overlaps.length; index += 1) {
        if (pairKey(overlaps[index].a, overlaps[index].b) === key) { return overlaps[index]; }
      }
      return null;
    }

    function observedRate(id) {
      var rates = [];
      overlaps.forEach(function (overlap) {
        if (String(overlap.a) === String(id) && overlap.a_rate !== undefined) { rates.push(Number(overlap.a_rate)); }
        if (String(overlap.b) === String(id) && overlap.b_rate !== undefined) { rates.push(Number(overlap.b_rate)); }
      });
      if (!rates.length) { return null; }
      return Math.max.apply(null, rates);
    }

    return {
      audit: audit,
      experiments: experiments,
      overlaps: overlaps,
      threshold: threshold,
      maxJaccard: maxJaccard,
      collisionPairs: collisionPairs,
      collisionKeys: collisionKeys,
      collisionIds: collisionIds,
      verdict: verdict,
      isCollision: verdict === "collision",
      afterEvidence: afterEvidence,
      displayJaccard: displayJaccard,
      displayVerdict: displayVerdict,
      displayIsCollision: displayIsCollision,
      overlapFor: overlapFor,
      observedRate: observedRate,
      sample: (audit._meta || {}).source === "sample",
      meta: audit._meta || {}
    };
  }

  function renderStats(model) {
    var items = [
      { label: "Experiments", value: String(model.experiments.length), sub: "Non-completed in scope" },
      { label: "Synthetic sample", value: number(model.audit.sample_size), sub: "Identities evaluated" },
      { label: "Threshold", value: pct(model.threshold), sub: "Maximum allowed Jaccard" },
      {
        label: model.afterEvidence ? "Collisions (before)" : "Collisions",
        value: String(model.collisionPairs.length),
        sub: model.afterEvidence ? "Audit snapshot" : "Pairs above threshold"
      }
    ];
    $("stats").innerHTML = items.map(function (item) {
      return "<div class='stat'><div class='stat-label'>" + esc(item.label) + "</div>" +
        "<div class='stat-value'>" + esc(item.value) + "</div>" +
        "<div class='stat-sub'>" + esc(item.sub) + "</div></div>";
    }).join("");
  }

  function renderExperiments(model) {
    if (!model.experiments.length) {
      $("experiment-grid").innerHTML = "<div class='empty'>No experiments in this audit. Run the seed, then regenerate audit.json.</div>";
      return;
    }
    $("experiment-grid").innerHTML = model.experiments.map(function (experiment, index) {
      var id = String(experiment.id);
      var status = String(experiment.status || "unknown").toLowerCase();
      var statusLabel = status === "created" ? "Draft" : (status.charAt(0).toUpperCase() + status.slice(1));
      var statusClass = status === "running" ? "chip--positive" : (status === "created" ? "chip--caution" : "chip--neutral");
      var hit = Boolean(model.collisionIds[id]);
      var segmentIds = Array.isArray(experiment.audience_segment_ids) ? experiment.audience_segment_ids : [];
      var tags = segmentIds.length ? segmentIds.map(function (segmentId) {
        return "<span class='tag'>Segment " + esc(segmentId) + "</span>";
      }).join("") : "<span class='tag'>No segment</span>";
      var rollout = Number(experiment.rollout_percentage);
      if (isNaN(rollout)) { rollout = 0; }
      var observed = model.observedRate(id);
      return "<article class='exp-card" + (hit ? " hit" : "") + "'>" +
        "<div class='exp-top'><span class='exp-id'>EXP-" + esc(experiment.id) + " · E" + (index + 1) + "</span>" +
        "<span class='exp-chips'><span class='chip " + statusClass + "'>" + esc(statusLabel) + "</span>" +
        (hit ? "<span class='chip chip--negative'>Collision</span>" : "") + "</span></div>" +
        "<h3>" + esc(experiment.name || "Unnamed experiment") + "</h3>" +
        "<div class='feature'>" + esc(experiment.feature || "unknown feature") + "</div>" +
        "<div class='tags'>" + tags + "</div>" +
        "<div class='mini-grid'>" +
        "<div><div class='mini-label'>Rollout</div><div class='mini-value'>" + pct(rollout / 100) + "</div>" +
        "<div class='bar'><span style='width:" + Math.max(0, Math.min(100, rollout)) + "%'></span></div></div>" +
        "<div><div class='mini-label'>" + (model.afterEvidence ? "Observed (before)" : "Observed enrollment") + "</div><div class='mini-value'>" + pct(observed) + "</div>" +
        "<div class='bar'><span style='width:" + Math.max(0, Math.min(100, Number(observed || 0) * 100)) + "%'></span></div></div>" +
        "</div></article>";
    }).join("");
  }

  function renderMatrix(model) {
    if (model.experiments.length < 2) {
      $("matrix").innerHTML = "<div class='empty'>A matrix needs at least two experiments.</div>";
      return;
    }
    var html = "<table class='matrix'><caption class='sr'>Pairwise Jaccard overlap between experiments</caption><thead><tr><th scope='col'>Experiment</th>";
    model.experiments.forEach(function (experiment, index) {
      html += "<th scope='col' title='" + esc(experiment.name) + "'>E" + (index + 1) + "</th>";
    });
    html += "</tr></thead><tbody>";
    model.experiments.forEach(function (row, rowIndex) {
      html += "<tr><th scope='row'><span class='row-id'>E" + (rowIndex + 1) + "</span>" + esc(row.name) + "</th>";
      model.experiments.forEach(function (col, colIndex) {
        if (rowIndex === colIndex) {
          html += "<td class='diag'>—</td>";
          return;
        }
        var overlap = model.overlapFor(row.id, col.id);
        if (!overlap) {
          html += "<td class='na'>—</td>";
          return;
        }
        var jaccard = Number(overlap.jaccard);
        var cssClass = jaccard === 0 ? "clear" : (jaccard >= model.threshold ? "collision" : "watch");
        html += "<td class='" + cssClass + "'><strong>" + pct(jaccard) + "</strong><small>" +
          number(overlap.shared) + " / " + number(overlap.union) + "</small></td>";
      });
      html += "</tr>";
    });
    html += "</tbody></table>";
    $("matrix").innerHTML = html;
    $("matrix-subtitle").textContent = model.afterEvidence
      ? ((model.verdict === "collision" ? "Before snapshot" : "Audit snapshot") + " · Jaccard = shared / union")
      : "Jaccard = shared / union";
  }

  function verdictFor(jaccard, threshold) {
    if (jaccard === null || jaccard === undefined || isNaN(Number(jaccard))) { return "not measured"; }
    var value = Number(jaccard);
    return (value > 0 && value >= threshold) ? "collision" : "isolated";
  }

  function beforeAfter(model) {
    var audit = model.audit;
    var before = null;
    var after = null;
    var note = "";

    if (state.receipt && state.receipt.before && state.receipt.after) {
      before = state.receipt.before;
      after = state.receipt.after;
      note = "Read from receipt.json.";
    } else if (state.verify) {
      before = { max_jaccard: state.verify.before_jaccard, verdict: verdictFor(state.verify.before_jaccard, model.threshold) };
      after = { max_jaccard: state.verify.after_jaccard, verdict: verdictFor(state.verify.after_jaccard, model.threshold) };
      note = "Read from verify.json.";
    } else if (audit.before_after && audit.before_after.before) {
      before = audit.before_after.before;
      after = audit.before_after.after || null;
      note = audit.before_after.note || "";
    } else {
      before = { max_jaccard: model.maxJaccard, verdict: model.verdict };
      note = "No receipt.json or verify.json yet. The right-hand panel stays empty until plan → apply → verify runs.";
    }

    var beforeValue = before && before.max_jaccard !== undefined ? Number(before.max_jaccard) : null;
    var afterValue = after && after.max_jaccard !== undefined ? Number(after.max_jaccard) : null;
    var afterClass = afterValue === 0 ? "clear" : "";
    var delta = beforeValue !== null && afterValue !== null ? beforeValue - afterValue : null;

    var html = "<div class='ba-grid'>" +
      "<div class='ba-card before'><div class='ba-label'>Before</div><div class='ba-value'>" + pct(beforeValue) + "</div>" +
      "<div class='ba-verdict'>" + esc(before && before.verdict || verdictFor(beforeValue, model.threshold)) + "</div>" +
      "<div class='ba-bar'><span style='width:" + Math.max(0, Math.min(100, (beforeValue || 0) * 100)) + "%'></span></div></div>" +
      "<div class='ba-arrow'>→</div>" +
      "<div class='ba-card after " + afterClass + "'><div class='ba-label'>After</div><div class='ba-value'>" + (afterValue === null ? "—" : pct(afterValue)) + "</div>" +
      "<div class='ba-verdict'>" + esc(after && after.verdict || verdictFor(afterValue, model.threshold)) + "</div>" +
      "<div class='ba-bar'><span style='width:" + Math.max(0, Math.min(100, (afterValue || 0) * 100)) + "%'></span></div></div>" +
      "</div>";
    if (delta !== null) {
      html += "<div class='ba-note'><strong>" + (Math.round(delta * 1000) / 10) + " points</strong> of overlap removed.</div>";
    }
    if (note) { html += "<div class='ba-note'>" + esc(note) + "</div>"; }
    if (model.sample) { html += "<div class='ba-note'>Illustrative sample, not a measured before/after. Run the engine for evidence.</div>"; }
    $("before-after").innerHTML = html;
  }

  function tokenTotal(counts) {
    if (!counts || typeof counts !== "object") { return 0; }
    return Object.keys(counts).reduce(function (total, key) { return total + Number(counts[key] || 0); }, 0);
  }

  function renderEvidence(model) {
    var receipt = state.receipt;
    var verify = state.verify;
    var rows = [];
    if (receipt) {
      var counts = receipt.token_count;
      var receiptTokens = counts && typeof counts === "object" && counts.receipt !== undefined
        ? Number(counts.receipt)
        : (typeof counts === "number" ? counts : Math.ceil(JSON.stringify(receipt).length / 4));
      var workflowTotal = typeof counts === "number" ? counts : tokenTotal(counts);
      rows.push(["receipt.json", "loaded"]);
      rows.push(["pass", String(Boolean(receipt.pass))]);
      rows.push(["changes", number(Array.isArray(receipt.changes) ? receipt.changes.length : receipt.changes)]);
      rows.push(["receipt est. tokens", number(receiptTokens)]);
      rows.push(["workflow artifacts est.", number(workflowTotal)]);
      rows.push(["rollback steps", number(Array.isArray(receipt.rollback) ? receipt.rollback.length : 0)]);
    } else if (verify) {
      rows.push(["verify.json", "loaded"]);
      rows.push(["pass", String(Boolean(verify.pass))]);
      rows.push(["before", pct(verify.before_jaccard)]);
      rows.push(["after", pct(verify.after_jaccard)]);
      rows.push(["sample", number(verify.sample_size)]);
    } else {
      rows.push(["receipt.json", "not found"]);
      rows.push(["verify.json", "not found"]);
      rows.push(["status", "audit only"]);
    }
    $("evidence").innerHTML = rows.map(function (row, index) {
      var valueClass = row[0] === "pass" ? (row[1] === "true" ? "pass" : "fail") : "";
      return "<div class='evidence-row'><span>" + esc(row[0]) + "</span><strong class='" + valueClass + "'>" + esc(row[1]) + "</strong></div>";
    }).join("") + (state.receipt || state.verify ? "" : "<div class='ba-note'>The dashboard reads <code>receipt.json</code> and <code>verify.json</code> from this directory when present.</div>");
  }

  function commandLine(command) {
    return "<div class='cmd'><span class='prompt'>$</span>" + esc(command) + "</div>";
  }

  function renderRunbook(model) {
    var commands = [
      "source lab/.env && export PYTHONPATH=\"skills/experiment-isolation/scripts${PYTHONPATH:+:$PYTHONPATH}\"",
      "python3 -m engine.cli audit --env \"$LAB_DEV_ENV_KEY\" --samples 500 --threshold 0.05 --out lab/dashboard/audit.json",
      "python3 -m engine.cli plan --audit lab/dashboard/audit.json --out lab/dashboard/plan.json",
      "python3 -m engine.cli apply --plan lab/dashboard/plan.json --approve \"<token>\" --out lab/dashboard/apply.json",
      "python3 -m engine.cli verify --plan lab/dashboard/plan.json --samples 500 --workers 2 --out lab/dashboard/verify.json",
      "python3 -m engine.cli receipt --audit lab/dashboard/audit.json --plan lab/dashboard/plan.json --apply lab/dashboard/apply.json --verify lab/dashboard/verify.json --out lab/dashboard/receipt.json"
    ];
    var html = "";
    if (model.sample) {
      html += "<div class='alert alert--caution'>This is sample data. Run <code>bash lab/run.sh audit</code> to replace it with a measured audit.</div>";
    }
    html += commands.map(commandLine).join("");
    html += "<div class='ba-note'>The full loop is approval gated (or use <code>bash skills/experiment-isolation/scripts/run.sh</code> from any directory). The dashboard never applies changes; it only reads the audit and evidence files.</div>";
    $("runbook").innerHTML = html;
  }

  function renderHeader(model) {
    var audit = model.audit;
    var environment = audit.environment || {};
    var meta = model.meta || {};
    var sourceChip = $("source-chip");
    sourceChip.className = "chip " + (model.sample ? "chip--caution" : "chip--positive");
    sourceChip.textContent = model.sample ? "Sample data" : "Engine audit";

    var metaItems = [];
    metaItems.push("Env: " + (environment.name || "unknown") + (environment.key_prefix ? " · " + environment.key_prefix + "…" : ""));
    metaItems.push(state.source);
    metaItems.push(number(audit.sample_size) + " samples");
    metaItems.push("Threshold " + pct(model.threshold));
    if (model.afterEvidence) { metaItems.push("After: " + model.afterEvidence.source); }
    if (meta.generated_at) { metaItems.push("Generated " + new Date(meta.generated_at).toLocaleString()); }
    $("env-meta").innerHTML = metaItems.map(function (item) {
      return "<span class='meta-item'>" + esc(item) + "</span>";
    }).join("");
    $("experiments-subtitle").textContent = model.afterEvidence
      ? (model.verdict === "collision" ? "Audit snapshot · before apply" : "Audit snapshot · current")
      : "Non-completed · one environment";

    $("sample-note").innerHTML = "";
    if (model.sample) {
      $("sample-note").innerHTML = "<div class='alert alert--caution' role='status'><strong>Sample audit.</strong> " +
        esc(meta.reason || "engine.cli is not available yet") +
        " The matrix is illustrative; it will be replaced by a measured audit.</div>";
    }
  }

  function renderVerdict(model) {
    var title = $("verdict-title");
    var copy = $("verdict-copy");
    if (!model.experiments.length) {
      title.textContent = "No experiments in scope";
      copy.innerHTML = "The audit contains no experiments. Seed the lab, then regenerate <code>audit.json</code>.";
    } else if (model.afterEvidence) {
      if (model.displayIsCollision) {
        title.textContent = "Overlap remains above threshold";
        copy.innerHTML = "Isolation evidence still shows <strong>" + pct(model.displayJaccard) +
          "</strong> overlap, above the " + pct(model.threshold) + " threshold. Check the evidence panel.";
      } else {
        title.textContent = "Overlap cleared";
        copy.innerHTML = "After isolation, no pair exceeds the " + pct(model.threshold) +
          " threshold. The matrix below is the <strong>" +
          (model.verdict === "collision" ? "before snapshot" : "latest audit snapshot") +
          "</strong>; the receipt is the after evidence.";
      }
    } else if (model.isCollision) {
      title.textContent = "Overlap exceeds threshold";
      copy.innerHTML = "<strong>" + model.collisionPairs.length + " pair" + (model.collisionPairs.length === 1 ? "" : "s") +
        "</strong> " + (model.collisionPairs.length === 1 ? "exceeds" : "exceed") + " the " + pct(model.threshold) +
        " overlap threshold. Shared audience means the two results are not independent.";
    } else {
      title.textContent = "Audiences are isolated";
      copy.innerHTML = "No pair exceeds the " + pct(model.threshold) + " overlap threshold. Each identity enters at most one experiment audience.";
    }
    $("max-jaccard").textContent = pct(model.displayJaccard);
    var gauge = $("gauge");
    gauge.style.setProperty("--pct", String(Math.max(0, Math.min(100, Math.round(model.displayJaccard * 100)))));
    gauge.style.setProperty("--threshold", String(Math.max(0, Math.min(100, model.threshold * 100))));
    gauge.style.setProperty("--verdict", model.displayIsCollision ? "var(--negative)" : "var(--positive)");
    var gaugeNote = $("gauge-note");
    if (gaugeNote) {
      gaugeNote.textContent = model.displayIsCollision ? "Above threshold" : "Within threshold";
    }
    var thresholdLabel = $("threshold-label");
    if (thresholdLabel) {
      thresholdLabel.textContent = "Threshold " + pct(model.threshold);
    }
  }

  function render() {
    var model = derive();
    document.body.classList.toggle("collision", model.displayIsCollision);
    document.body.classList.toggle("isolated", !model.displayIsCollision);
    renderHeader(model);
    renderVerdict(model);
    renderStats(model);
    renderExperiments(model);
    renderMatrix(model);
    beforeAfter(model);
    renderEvidence(model);
    renderRunbook(model);
  }

  function renderError(error) {
    document.body.classList.remove("isolated");
    document.body.classList.add("collision");
    $("source-chip").className = "chip chip--negative";
    $("source-chip").textContent = "No data";
    $("verdict-title").textContent = "Audit not found";
    $("verdict-copy").innerHTML = "The dashboard could not load <code>audit.json</code>. Generate an audit, then refresh.";
    $("env-meta").innerHTML = "";
    $("sample-note").innerHTML = "<div class='alert alert--negative' role='alert'><strong>Expected file:</strong> audit.json in this directory.<br><strong>Command:</strong> bash lab/run.sh<br><strong>Error:</strong> " + esc(error && error.message || error) + "</div>";
    ["stats", "experiment-grid", "matrix", "before-after", "evidence", "runbook"].forEach(function (id) {
      $(id).innerHTML = "<div class='empty'>Nothing to render yet.</div>";
    });
    $("max-jaccard").textContent = "—";
    $("gauge-note").textContent = "No audit loaded";
    var gauge = $("gauge");
    gauge.style.setProperty("--pct", "0");
    gauge.style.setProperty("--threshold", "0");
    gauge.style.setProperty("--verdict", "var(--mute)");
    var thresholdLabel = $("threshold-label");
    if (thresholdLabel) {
      thresholdLabel.textContent = "Threshold —";
    }
  }

  async function load() {
    setLoading(true);
    var audit = null;
    state.source = "audit.json";
    try {
      audit = await fetchJson("audit.json", true);
    } catch (error) {
      try {
        audit = await fetchJson("audit.sample.json", true);
        state.source = "audit.sample.json (fallback)";
      } catch (sampleError) {
        renderError(error);
        setLoading(false);
        return;
      }
    }
    state.audit = audit;
    var extras = await Promise.all([fetchJson("receipt.json", false), fetchJson("verify.json", false)]);
    state.receipt = extras[0];
    state.verify = extras[1];
    render();
    setLoading(false);
  }

  $("refresh").addEventListener("click", load);
  load();
}());
