(function () {
  const auth = window.AppAuth;
  const session = auth?.getSession();

  if (!session) {
    return;
  }

  const $ = (selector) => document.querySelector(selector);
  const elements = {
    title: $("#rosterTitle"),
    meta: $("#rosterMeta"),
    classSelect: $("#rosterClassSelect"),
    metrics: $("#rosterMetrics"),
    search: $("#rosterSearch"),
    count: $("#rosterCount"),
    grid: $("#rosterGrid"),
  };

  const state = {
    classes: [],
    classId: "",
    roster: null,
    query: "",
    loading: false,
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

  function classLabel(classItem) {
    if (!classItem) {
      return "";
    }

    const name = String(classItem.name || "").trim();
    const grade = String(classItem.grade || "").trim();
    return grade && !name.includes(grade) ? `${name}（${grade}）` : name;
  }

  async function api(action, query = {}) {
    const params = new URLSearchParams({ action, ...query });
    const response = await auth.request(`/api/mvp?${params}`, { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(payload.message || "班级名单加载失败。");
    }

    return payload;
  }

  function setUrlClass(classId) {
    const url = new URL(window.location.href);
    url.searchParams.set("classId", classId);
    window.history.replaceState(null, "", url);
  }

  function renderClassSelect() {
    elements.classSelect.innerHTML = state.classes
      .map(
        (classItem) =>
          `<option value="${escapeHtml(classItem.id)}" ${
            classItem.id === state.classId ? "selected" : ""
          }>${escapeHtml(classLabel(classItem))}</option>`
      )
      .join("");
    elements.classSelect.disabled = state.classes.length < 2;
  }

  function renderHeader() {
    const classItem = state.classes.find((item) => item.id === state.classId);

    if (!classItem) {
      elements.title.textContent = "还没有班级";
      elements.meta.textContent = "先创建班级并导入学生名单，再查看学生档案。";
      return;
    }

    const rosterClass = state.roster?.class || {};
    const studentCount = Number(rosterClass.studentCount || 0);
    const activeCount = Number(rosterClass.activeStudentCount || 0);
    document.title = `${classItem.name} · 班级名单`;
    elements.title.textContent = classLabel(classItem);
    elements.meta.textContent = studentCount
      ? `${studentCount} 名学生 · ${activeCount} 人已有批改记录`
      : "班级已创建，还没有导入学生名单。";
  }

  function renderMetrics() {
    if (!state.roster) {
      elements.metrics.innerHTML = "";
      return;
    }

    const rosterClass = state.roster.class;

    elements.metrics.innerHTML = `
      <div class="hw-metric"><span>班级学生</span><strong>${Number(rosterClass.studentCount || 0)}</strong></div>
      <div class="hw-metric"><span>有批改记录</span><strong>${Number(rosterClass.activeStudentCount || 0)}</strong></div>
      <div class="hw-metric"><span>班级平均得分率</span><strong>${formatPercent(state.roster.classAverageRate)}</strong></div>
    `;
  }

  function renderEmpty(title, message, actionHtml = "") {
    elements.grid.innerHTML = `
      <div class="roster-empty">
        <strong>${escapeHtml(title)}</strong>
        <p>${escapeHtml(message)}</p>
        ${actionHtml}
      </div>
    `;
  }

  function renderNoClasses() {
    elements.metrics.innerHTML = "";
    elements.count.textContent = "";
    elements.search.disabled = true;
    elements.search.value = "";
    renderEmpty(
      "还没有班级",
      "先在班级管理中创建班级并导入学生名单，之后每次批改都会自动汇总成学生档案。",
      '<a class="primary-button" href="./class-setup.html">去创建班级</a>'
    );
  }

  function matchesQuery(student) {
    const query = state.query.trim().toLowerCase();

    if (!query) {
      return true;
    }

    return `${student.name || ""} ${student.studentNo || ""}`.toLowerCase().includes(query);
  }

  function renderGrid() {
    const students = state.roster?.students || [];
    const visible = students.filter(matchesQuery);
    const total = students.length;
    elements.count.textContent = total
      ? state.query.trim()
        ? `显示 ${visible.length} / ${total} 名学生`
        : `共 ${total} 名学生`
      : "";

    if (!total) {
      renderEmpty(
        "班级名单为空",
        "先导入学生名单，拍照批改后即可在这里查看每位学生的总体学情。",
        '<a class="primary-button" href="./class-setup.html">去管理名单</a>'
      );
      return;
    }

    if (!visible.length) {
      renderEmpty("没有匹配的学生", "换个姓名或学号再试试。");
      return;
    }

    elements.grid.innerHTML = visible
      .map((student) => {
        const hasData = student.examCount > 0;
        const lastLabel = hasData
          ? `最近：${student.lastExamName || "作业"} ${formatPercent(student.lastRate)}`
          : "暂无批改记录";
        return `
          <a class="roster-card" href="./student-profile.html?studentId=${encodeURIComponent(student.id)}" aria-label="查看 ${escapeHtml(student.name)} 的学情档案">
            <span class="roster-avatar" aria-hidden="true">${escapeHtml(String(student.name || "学").slice(0, 1))}</span>
            <span class="roster-card-main">
              <strong>${escapeHtml(student.name)}</strong>
              <span class="roster-card-meta">${escapeHtml(student.studentNo || "无学号")} · ${student.examCount || 0} 次作业</span>
              <span class="roster-card-last">${escapeHtml(lastLabel)}</span>
            </span>
            <span class="roster-card-side">
              <span class="roster-card-rate ${hasData ? "" : "is-empty"}">${hasData ? formatPercent(student.rate) : "暂无数据"}</span>
              <small>${hasData ? "整体得分率" : "无批改记录"}</small>
            </span>
            <span class="roster-card-bar" aria-hidden="true"><i style="width: ${
              hasData ? Math.max(3, Math.round(Number(student.rate) * 100)) : 0
            }%"></i></span>
          </a>
        `;
      })
      .join("");
  }

  async function loadRoster() {
    if (!state.classId) {
      return;
    }

    state.loading = true;
    elements.grid.innerHTML = '<p class="profile-loading">正在加载班级名单…</p>';

    try {
      state.roster = await api("class-roster", { classId: state.classId });
      renderHeader();
      renderMetrics();
      renderGrid();
    } catch (error) {
      state.roster = null;
      renderHeader();
      elements.metrics.innerHTML = "";
      elements.count.textContent = "";
      elements.grid.innerHTML = `
        <div class="roster-empty profile-error">
          <strong>名单加载失败</strong>
          <p>${escapeHtml(error.message)}</p>
          <button class="primary-button" type="button" id="rosterRetry">重新加载</button>
        </div>
      `;
      const retry = $("#rosterRetry");
      retry?.addEventListener("click", () => loadRoster());
    } finally {
      state.loading = false;
    }
  }

  function selectClass(classId, { syncShell = false } = {}) {
    if (!classId || classId === state.classId) {
      return;
    }

    state.classId = classId;
    state.query = "";
    elements.search.value = "";
    auth.setDefaultClassId(classId);
    renderClassSelect();
    setUrlClass(classId);

    if (syncShell && window.AppShell?.getClassId?.()) {
      window.AppShell.applyClass(classId);
    }

    loadRoster();
  }

  function init() {
    state.classes = [];
    elements.classSelect.addEventListener("change", () => {
      selectClass(elements.classSelect.value, { syncShell: true });
    });
    elements.search.addEventListener("input", () => {
      state.query = elements.search.value;
      renderGrid();
    });

    window.addEventListener("default-class-changed", (event) => {
      const classId = event.detail?.classId || "";

      if (classId && classId !== state.classId) {
        selectClass(classId);
      }
    });

    api("bootstrap")
      .then((payload) => {
        state.classes = payload.classes || [];
        const urlClassId = new URLSearchParams(window.location.search).get("classId") || "";
        const storedClassId = auth.getDefaultClassId();
        const valid = (classId) => state.classes.some((item) => item.id === classId);
        state.classId = [urlClassId, storedClassId].find(valid) || state.classes[0]?.id || "";

        renderClassSelect();

        if (!state.classId) {
          renderHeader();
          renderNoClasses();
          return;
        }

        auth.setDefaultClassId(state.classId);
        setUrlClass(state.classId);
        loadRoster();
      })
      .catch((error) => {
        elements.title.textContent = "班级名单加载失败";
        elements.meta.textContent = error.message;
        renderEmpty("无法读取班级", error.message);
      });
  }

  init();
})();
