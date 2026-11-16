(function () {
  const auth = window.AppAuth;
  const session = auth?.getSession();

  if (!session) {
    return;
  }

  const $ = (selector) => document.querySelector(selector);
  const studentId = new URLSearchParams(window.location.search).get("studentId") || "";
  const elements = {
    back: $("#profileBack"),
    avatar: $("#profileAvatar"),
    name: $("#profileName"),
    meta: $("#profileMeta"),
    score: $("#profileScore"),
    rate: $("#profileRate"),
    rateMeta: $("#profileRateMeta"),
    metrics: $("#profileMetrics"),
    content: $("#profileContent"),
  };

  const state = {
    profile: null,
    aiLoading: false,
    aiError: "",
  };

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function formatPercent(rate) {
    return Number.isFinite(Number(rate)) ? `${Math.round(Number(rate) * 100)}%` : "—";
  }

  function formatNumber(value) {
    const numeric = Number(value);

    if (!Number.isFinite(numeric)) {
      return "0";
    }

    return Number.isInteger(numeric) ? String(numeric) : numeric.toFixed(1).replace(/\.0$/, "");
  }

  function formatDate(value) {
    if (!value) {
      return "未填日期";
    }

    const text = String(value);

    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      return text.replaceAll("-", ".");
    }

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      return text;
    }

    const pad = (part) => String(part).padStart(2, "0");
    return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
  }

  function textItem(item) {
    if (typeof item === "string") {
      return item;
    }

    if (item && typeof item === "object") {
      return item.text || item.reason || item.point || item.description || "";
    }

    return String(item ?? "");
  }

  function itemList(items, max = 0) {
    return (Array.isArray(items) ? items : [])
      .map(textItem)
      .filter(Boolean)
      .slice(0, max || undefined);
  }

  function resultBadge(question) {
    if (question.needsReview) {
      return { label: "待复核", className: "pending" };
    }

    if (question.score >= question.maxScore - 0.001) {
      return { label: "正确", className: "correct" };
    }

    if (question.score <= 0.001) {
      return { label: "错误", className: "wrong" };
    }

    return { label: "部分正确", className: "partial" };
  }

  async function api(action, query = {}) {
    const params = new URLSearchParams({ action, ...query });
    const response = await auth.request(`/api/mvp?${params}`, { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(payload.message || "学生档案加载失败。");
    }

    return payload;
  }

  function renderHeader() {
    const profile = state.profile;
    const student = profile.student;
    const overview = profile.overview;
    const className = student.className || "未分班";

    document.title = `${student.name} · 学情档案`;
    elements.avatar.textContent = String(student.name || "学").slice(0, 1);
    elements.name.textContent = student.name;
    elements.meta.textContent = [
      className,
      student.studentNo || "无学号",
      `${overview.examCount} 次作业`,
      `${overview.questionCount} 道题`,
    ]
      .filter(Boolean)
      .join(" · ");
    elements.score.hidden = false;
    elements.rate.textContent = overview.questionCount ? formatPercent(overview.rate) : "—";
    elements.rateMeta.textContent = overview.questionCount
      ? `${formatNumber(overview.achieved)} / ${formatNumber(overview.max)} 分`
      : "暂无批改记录";
    elements.back.href = student.classId
      ? `./class-roster.html?classId=${encodeURIComponent(student.classId)}`
      : "./class-roster.html";
  }

  function renderMetrics() {
    const { overview, comparison } = state.profile;

    elements.metrics.innerHTML = `
      <div class="hw-metric"><span>历次作业</span><strong>${overview.examCount}</strong></div>
      <div class="hw-metric"><span>批改题目</span><strong>${overview.questionCount}</strong></div>
      <div class="hw-metric"><span>总体得分率</span><strong>${formatPercent(overview.rate)}</strong></div>
      <div class="hw-metric"><span>班级平均</span><strong>${
        comparison.classRate === null || comparison.classRate === undefined
          ? "—"
          : formatPercent(comparison.classRate)
      }</strong></div>
    `;
  }

  function renderAiBody(analysis) {
    const summary = typeof analysis?.summary === "string" ? analysis.summary : "";
    const strengths = itemList(analysis?.strengths);
    const weakKnowledgePoints = Array.isArray(analysis?.weakKnowledgePoints)
      ? analysis.weakKnowledgePoints.filter((item) => item && item.knowledgePoint)
      : [];
    const patterns = itemList(analysis?.patterns);
    const plan = itemList(analysis?.plan);
    const encouragement = typeof analysis?.encouragement === "string" ? analysis.encouragement : "";

    return `
      ${summary ? `<p class="ai-summary">${escapeHtml(summary)}</p>` : ""}
      ${strengths.length ? `<div class="ai-chips">${strengths.map((item) => `<span class="ai-chip">${escapeHtml(item)}</span>`).join("")}</div>` : ""}
      ${
        weakKnowledgePoints.length
          ? `
        <div class="ai-block">
          <h3>需要重点补的知识点</h3>
          <div class="ai-weak-list">
            ${weakKnowledgePoints
              .map(
                (item) => `
                <div class="ai-weak-item">
                  <strong>${escapeHtml(item.knowledgePoint)}</strong>
                  ${item.reason ? `<p>${escapeHtml(item.reason)}</p>` : ""}
                  ${item.suggestion ? `<em>建议：${escapeHtml(item.suggestion)}</em>` : ""}
                </div>
              `
              )
              .join("")}
          </div>
        </div>
      `
          : ""
      }
      ${
        patterns.length || plan.length
          ? `
        <div class="ai-grid">
          ${
            patterns.length
              ? `<div class="ai-block"><h3>错误规律</h3><ul>${patterns.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></div>`
              : ""
          }
          ${
            plan.length
              ? `<div class="ai-block"><h3>下一步建议</h3><ul>${plan.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></div>`
              : ""
          }
        </div>
      `
          : ""
      }
      ${encouragement ? `<p class="ai-encourage">${escapeHtml(encouragement)}</p>` : ""}
    `;
  }

  function renderAiPanel() {
    const profile = state.profile;
    const ai = profile.ai;
    const hasData = profile.exams.length > 0;
    const hasAi = Boolean(ai?.analysis && Object.keys(ai.analysis).length);
    const stale = hasAi && !ai.upToDate;
    const actionLabel = !hasAi ? "生成 AI 诊断" : stale ? "更新 AI 诊断" : "重新生成";
    const buttonClass = hasAi && !stale ? "is-secondary" : "";
    const statusText = hasAi
      ? stale
        ? "有新批改，建议更新诊断"
        : `更新于 ${formatDate(ai.createdAt)}`
      : hasData
        ? "基于最近 12 次作业的批改文字生成，约需 10–30 秒"
        : "完成一次批改后即可生成";

    return `
      <article class="profile-panel profile-ai">
        <div class="profile-ai-head">
          <div class="profile-ai-title">
            <span class="profile-ai-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M12 4.2l1.9 4.4 4.4 1.9-4.4 1.9L12 16.8l-1.9-4.4-4.4-1.9 4.4-1.9L12 4.2Z" /><path d="M18.2 15.4l.8 1.8 1.8.8-1.8.8-.8 1.8-.8-1.8-1.8-.8 1.8-.8.8-1.8Z" /></svg>
            </span>
            <div>
              <h2>AI 学情诊断</h2>
              <p class="${stale ? "profile-ai-status is-stale" : "profile-ai-status"}">${escapeHtml(statusText)}</p>
            </div>
          </div>
          <div class="profile-ai-actions">
            ${
              state.aiLoading
                ? '<button class="ai-generate" type="button" disabled>正在分析…</button>'
                : hasData
                  ? `<button class="ai-generate ${buttonClass}" type="button" data-ai-generate="1" data-ai-force="${hasAi ? "1" : "0"}">${actionLabel}</button>`
                  : ""
            }
          </div>
        </div>
        <div class="ai-body">
          ${
            state.aiError
              ? `<div class="ai-empty"><strong>生成失败</strong><p>${escapeHtml(state.aiError)}</p></div>`
              : hasAi
                ? renderAiBody(ai.analysis)
                : `<div class="ai-empty"><strong>还没有总体诊断</strong><p>${
                    hasData
                      ? "先把每次作业的得分和评语汇总成一份整体判断：优势、薄弱知识点、错误规律和下一步建议。"
                      : "这位学生还没有已批改的作业。批改后会自动汇总历次表现，再生成诊断。"
                  }</p></div>`
          }
        </div>
      </article>
    `;
  }

  function renderComparePanel() {
    const knowledgePoints = state.profile.knowledgePoints || [];

    if (!knowledgePoints.length) {
      return `
        <article class="profile-panel">
          <header>
            <div><h2>知识点掌握</h2><p>个人得分率与班级平均对比，不显示排名。</p></div>
          </header>
          <p class="profile-empty-note">还没有足够的知识点记录。完成更多批改后，这里会按掌握程度从弱到强排列。</p>
        </article>
      `;
    }

    const sorted = [...knowledgePoints].sort((left, right) => left.rate - right.rate);
    const barWidth = (rate) => (Number(rate) > 0 ? Math.max(2, Math.round(Number(rate) * 100)) : 0);
    const renderRow = (item) => {
      const hasClass = item.classRate !== null && item.classRate !== undefined;
      return `
        <div class="compare-row">
          <div class="compare-name">
            ${escapeHtml(item.name)}
            <small>${item.attempts || 0} 次作答</small>
          </div>
          <div class="compare-bars">
            <div class="compare-bar-line">
              <span>个人</span>
              <div class="compare-bar"><i style="width: ${barWidth(item.rate)}%"></i></div>
            </div>
            ${
              hasClass
                ? `<div class="compare-bar-line"><span>班级</span><div class="compare-bar is-class"><i style="width: ${barWidth(
                    item.classRate
                  )}%"></i></div></div>`
                : ""
            }
          </div>
          <div class="compare-rate">
            ${formatPercent(item.rate)}
            <em>${hasClass ? `班级 ${formatPercent(item.classRate)}` : "班级暂无数据"}</em>
          </div>
        </div>
      `;
    };
    const visible = sorted.slice(0, 6);
    const rest = sorted.slice(6);

    return `
      <article class="profile-panel">
        <header>
          <div><h2>知识点掌握</h2><p>按个人得分率从弱到强排列；班级平均仅作对比，不显示排名。</p></div>
        </header>
        <div class="profile-compare-list">${visible.map(renderRow).join("")}</div>
        ${
          rest.length
            ? `<details class="compare-more">
                <summary>查看全部 ${sorted.length} 个知识点</summary>
                <div class="profile-compare-list">${rest.map(renderRow).join("")}</div>
              </details>`
            : ""
        }
      </article>
    `;
  }

  function renderQuestion(question) {
    const badge = resultBadge(question);
    const knowledgePoints = itemList(question.knowledgePoints);
    const deductions = itemList(question.deductions);
    const suggestions = itemList(question.suggestions);

    return `
      <article class="profile-question">
        <header>
          <div class="profile-question-title">
            <strong>${escapeHtml(question.questionNo)}｜${escapeHtml(question.questionType || "未标注题型")}</strong>
            <span>${knowledgePoints.length ? escapeHtml(knowledgePoints.join("、")) : "未标注知识点"}</span>
          </div>
          <div class="profile-question-score">
            ${formatNumber(question.score)}<small> / ${formatNumber(question.maxScore)}</small>
            <span class="result-badge result-${badge.className}">${badge.label}</span>
          </div>
        </header>
        ${
          question.level || knowledgePoints.length
            ? `<div class="question-tags">
                ${question.level ? `<span class="question-tag">${escapeHtml(question.level)}</span>` : ""}
                ${knowledgePoints.map((item) => `<span class="question-tag ${item === "未标注知识点" ? "is-weak" : ""}">${escapeHtml(item)}</span>`).join("")}
              </div>`
            : ""
        }
        ${question.analysis ? `<p>${escapeHtml(question.analysis)}</p>` : ""}
        ${
          deductions.length
            ? `<div class="question-block"><strong>扣分点</strong><ul>${deductions
                .map((item) => `<li>${escapeHtml(item)}</li>`)
                .join("")}</ul></div>`
            : ""
        }
        ${
          suggestions.length
            ? `<div class="question-block"><strong>改进建议</strong><ul>${suggestions
                .map((item) => `<li>${escapeHtml(item)}</li>`)
                .join("")}</ul></div>`
            : ""
        }
        ${
          question.teacherComment
            ? `<div class="question-comment">教师评语：${escapeHtml(question.teacherComment)}</div>`
            : ""
        }
      </article>
    `;
  }

  function renderTimelinePanel() {
    const exams = state.profile.exams || [];

    if (!exams.length) {
      return `
        <article class="profile-panel">
          <header>
            <div><h2>历次作业</h2><p>每次作业的得分与逐题评语会按时间倒序排列。</p></div>
          </header>
          <p class="profile-empty-note">还没有已批改的作业。完成一次拍照批改后，这里会自动出现历次作业详情。</p>
        </article>
      `;
    }

    const items = exams
      .map(
        (exam) => `
        <details class="exam-item">
          <summary>
            <span class="exam-main">
              <strong>${escapeHtml(exam.name)}</strong>
              <small>${escapeHtml(formatDate(exam.examDate))}${exam.subject ? ` · ${escapeHtml(exam.subject)}` : ""} · ${
                exam.questionCount
              } 题${exam.reviewCount ? ` · ${exam.reviewCount} 题待复核` : ""}</small>
            </span>
            <span class="exam-score">
              <strong>${formatNumber(exam.achieved)} / ${formatNumber(exam.max)}</strong>
              <span>得分率 ${formatPercent(exam.rate)}</span>
              ${
                exam.classRate === null || exam.classRate === undefined
                  ? ""
                  : `<em>班级平均 ${formatPercent(exam.classRate)}</em>`
              }
            </span>
          </summary>
          <div class="exam-body">
            ${exam.questions.map(renderQuestion).join("")}
          </div>
        </details>
      `
      )
      .join("");

    return `
      <article class="profile-panel">
        <header>
          <div><h2>历次作业</h2><p>共 ${exams.length} 次；点开任意一次可查看逐题得分、评语与扣分点。</p></div>
        </header>
        <div class="profile-timeline">${items}</div>
      </article>
    `;
  }

  function renderContent() {
    elements.content.innerHTML = [
      renderAiPanel(),
      renderComparePanel(),
      renderTimelinePanel(),
    ].join("");
  }

  function renderError(error) {
    elements.name.textContent = "无法打开学生档案";
    elements.meta.textContent = error.message;
    elements.content.innerHTML = `
      <div class="profile-panel profile-error">
        <p class="profile-empty-note">${escapeHtml(error.message)}</p>
        <div style="margin-top: 12px"><a class="primary-button" href="./class-roster.html">返回班级名单</a></div>
      </div>
    `;
  }

  async function generateAi(force) {
    if (state.aiLoading) {
      return;
    }

    state.aiLoading = true;
    state.aiError = "";
    renderContent();

    try {
      const response = await auth.request("/api/mvp?action=student-ai-analysis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId, force }),
      });
      const payload = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(payload.message || "AI 诊断生成失败，请稍后重试。");
      }

      state.profile.ai = {
        analysis: payload.analysis || {},
        model: payload.model || "",
        createdAt: payload.createdAt || new Date().toISOString(),
        upToDate: true,
      };
    } catch (error) {
      state.aiError = error.message;
    } finally {
      state.aiLoading = false;
      renderContent();
    }
  }

  elements.content.addEventListener("click", (event) => {
    const button = event.target.closest("[data-ai-generate]");

    if (button) {
      generateAi(button.dataset.aiForce === "1");
    }
  });

  if (!studentId) {
    renderError(new Error("缺少学生信息，请从班级名单进入。"));
    return;
  }

  api("student-profile", { studentId })
    .then((profile) => {
      state.profile = profile;
      renderHeader();
      renderMetrics();
      renderContent();
    })
    .catch((error) => {
      renderError(error);
    });
})();
