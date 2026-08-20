(function () {
  "use strict";

  const IDIOMS = window.IDIOMS || [];
  const COMMON = window.COMMON || {};
  const EXTRA_IDIOMS = window.EXTRA_IDIOMS || [];

  // 词库数据加载保护：如果 idioms.js 未正确加载，给出明确提示而不是白屏崩溃。
  if (!Array.isArray(IDIOMS) || !IDIOMS.length) {
    var showLoadError = function () {
      var wordEl = document.getElementById("currentWord");
      var pyEl = document.getElementById("currentPinyin");
      var hintEl = document.getElementById("submitHint");
      if (wordEl) wordEl.textContent = "词库加载失败";
      if (pyEl) pyEl.textContent = "data/idioms.js 未正确加载";
      if (hintEl) hintEl.textContent = "请检查文件是否完整后刷新，或换一个浏览器打开";
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", showLoadError);
    } else {
      showLoadError();
    }
    return;
  }
  const BY_WORD = new Map();
  const BY_FIRST_PINYIN = new Map();
  const EXTRA_BY_WORD = new Map();
  const EXTRA_BY_FIRST_PINYIN = new Map();
  const CHAR_PINYIN = new Map();
  const CHAR_FREQ = new Map();
  const ONLINE_LOOKUP_CACHE = new Map();
  const RANK_CACHE = new Map();

  function splitPinyin(pinyin) {
    return String(pinyin || "").trim().split(/\s+/);
  }

  function stripTone(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z]/g, "");
  }

  IDIOMS.forEach(function (row, i) {
    const word = row[0];
    BY_WORD.set(word, i);

    const first = word[0];
    const syllables = splitPinyin(row[1]);
    const firstSyllable = syllables[0] || "";
    if (firstSyllable && !CHAR_PINYIN.has(first)) {
      CHAR_PINYIN.set(first, firstSyllable);
    }
    const firstBase = stripTone(firstSyllable);
    if (firstBase) {
      if (!BY_FIRST_PINYIN.has(firstBase)) BY_FIRST_PINYIN.set(firstBase, []);
      BY_FIRST_PINYIN.get(firstBase).push(i);
    }

    for (let j = 0; j < word.length; j++) {
      CHAR_FREQ.set(word[j], (CHAR_FREQ.get(word[j]) || 0) + 1);
    }
  });

  IDIOMS.forEach(function (row) {
    const word = row[0];
    const syllables = splitPinyin(row[1]);
    for (let j = 0; j < word.length && j < syllables.length; j++) {
      if (!CHAR_PINYIN.has(word[j])) {
        CHAR_PINYIN.set(word[j], syllables[j]);
      }
    }
  });

  EXTRA_IDIOMS.forEach(function (row) {
    const entry = {
      word: row[0],
      pinyin: row[1],
      meaning: row[2],
      example: row[3],
      derivation: row[4] || ""
    };
    EXTRA_BY_WORD.set(entry.word, entry);
    const firstBase = stripTone(splitPinyin(entry.pinyin)[0]);
    if (firstBase) {
      if (!EXTRA_BY_FIRST_PINYIN.has(firstBase)) {
        EXTRA_BY_FIRST_PINYIN.set(firstBase, []);
      }
      EXTRA_BY_FIRST_PINYIN.get(firstBase).push(entry);
    }
  });

  const MAX_CHAR_FREQ = (function () {
    let max = 1;
    CHAR_FREQ.forEach(function (count) {
      if (count > max) max = count;
    });
    return max;
  })();

  const STARTERS = [
    "一心一意", "龙马精神", "画龙点睛", "马到成功", "花好月圆",
    "心想事成", "万事如意", "天长地久", "风和日丽", "山清水秀",
    "鸟语花香", "春暖花开", "金玉满堂", "步步高升", "喜气洋洋",
    "欣欣向荣", "蒸蒸日上", "千山万水", "海阔天空", "星罗棋布",
    "妙笔生花", "文思泉涌", "学富五车", "出口成章", "谈笑风生",
    "意犹未尽", "言简意赅", "语重心长", "情真意切", "心心相印"
  ];

  const STARTER_SET = new Set(STARTERS);

  const state = {
    chain: [],
    used: new Set(),
    hints: [],
    previousHints: new Set(),
    online: false,
    lookupBusy: false,
    hintsBusy: false,
    hintPage: 1,
    hintTotalPages: 1
  };

  const el = {
    sourceBadge: document.getElementById("sourceBadge"),
    sourceText: document.getElementById("sourceText"),
    chainCount: document.getElementById("chainCount"),
    currentWord: document.getElementById("currentWord"),
    currentPinyin: document.getElementById("currentPinyin"),
    currentMeaning: document.getElementById("currentMeaning"),
    tailChar: document.getElementById("tailChar"),
    tailPromptPrefix: document.getElementById("tailPromptPrefix"),
    tailPromptSuffix: document.getElementById("tailPromptSuffix"),
    submitHint: document.getElementById("submitHint"),
    form: document.getElementById("submitForm"),
    input: document.getElementById("idiomInput"),
    submitBtn: document.getElementById("submitBtn"),
    hintBtn: document.getElementById("hintBtn"),
    restartBtn: document.getElementById("restartBtn"),
    hintsArea: document.getElementById("hintsArea"),
    hintList: document.getElementById("hintList"),
    hintStatus: document.getElementById("hintStatus"),
    refreshHintsBtn: document.getElementById("refreshHintsBtn"),
    timeline: document.getElementById("chainTimeline"),
    toast: document.getElementById("toast")
  };

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function localEntry(word) {
    const extra = EXTRA_BY_WORD.get(word);
    if (extra) return extra;
    const i = BY_WORD.get(word);
    if (i == null) return null;
    const row = IDIOMS[i];
    return {
      word: row[0],
      pinyin: row[1],
      meaning: row[2],
      example: row[3],
      derivation: row[4]
    };
  }

  function netEntry(item) {
    const meaning =
      (item.xxsy && item.xxsy.length && item.xxsy.join("")) ||
      (item.jbsy && item.jbsy.length && item.jbsy.join("")) ||
      "";
    return {
      word: item.name || "",
      pinyin: item.pinyin || "",
      meaning: meaning,
      example: item.liju || "",
      derivation: item.chuchu || ""
    };
  }

  async function lookupOnline(word) {
    if (ONLINE_LOOKUP_CACHE.has(word)) {
      return ONLINE_LOOKUP_CACHE.get(word);
    }
    const controller = new AbortController();
    const timer = setTimeout(function () {
      controller.abort();
    }, 4500);
    try {
      const url =
        "https://api.timelessq.com/idiom?wd=" + encodeURIComponent(word);
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: "application/json" }
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const json = await res.json();
      if (json.errno !== 0) throw new Error(json.errmsg || "api error");
      const data = json.data || {};
      const list = data.data || [];
      let entry = null;
      for (let i = 0; i < list.length; i++) {
        const mapped = netEntry(list[i]);
        if (mapped.word === word) {
          entry = mapped;
          break;
        }
      }
      if (!entry && list.length) {
        entry = netEntry(list[0]);
      }
      ONLINE_LOOKUP_CACHE.set(word, entry);
      return entry;
    } catch (err) {
      ONLINE_LOOKUP_CACHE.set(word, null);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function pickStarter() {
    const pool = STARTERS.filter(function (word) {
      return BY_WORD.has(word);
    });
    let word = pool.length
      ? pool[Math.floor(Math.random() * pool.length)]
      : "";
    if (!word && IDIOMS.length) {
      word = IDIOMS[Math.floor(Math.random() * IDIOMS.length)][0];
    }
    if (!word) return null;
    return localEntry(word);
  }

  function currentTail() {
    const last = state.chain[state.chain.length - 1];
    return last ? last.word[last.word.length - 1] : "";
  }

  function currentTailPinyin() {
    const last = state.chain[state.chain.length - 1];
    if (last) {
      const syllables = splitPinyin(last.pinyin);
      if (syllables.length) return syllables[syllables.length - 1];
    }
    const tail = currentTail();
    return CHAR_PINYIN.get(tail) || tail;
  }

  function firstSyllableBase(entry) {
    if (!entry || !entry.word) return "";
    const syllables = splitPinyin(entry.pinyin);
    return stripTone(syllables[0] || entry.word[0]);
  }

  function wordCommonScore(word) {
    let total = 0;
    for (let i = 0; i < word.length; i++) {
      total += (CHAR_FREQ.get(word[i]) || 0) / MAX_CHAR_FREQ;
    }
    return total / word.length;
  }

  function rank(entry) {
    const cached = RANK_CACHE.get(entry.word);
    if (cached !== undefined) return cached;
    let score = 0;
    const commonCount = COMMON[entry.word];
    if (commonCount) {
      score += Math.log10(commonCount) * 4;
    }
    score += wordCommonScore(entry.word) * 5;
    if (entry.meaning) score += 2;
    if (entry.example) score += 2;
    if (entry.derivation) score += 1;
    if (STARTER_SET.has(entry.word)) score += 6;
    RANK_CACHE.set(entry.word, score);
    return score;
  }

  function matchesMode(entry) {
    if (!entry || !entry.word) return false;
    return firstSyllableBase(entry) === stripTone(currentTailPinyin());
  }

  function getLocalPool() {
    const base = stripTone(currentTailPinyin());
    const indexes = (BY_FIRST_PINYIN.get(base) || []).slice();

    const out = [];
    for (let i = 0; i < indexes.length; i++) {
      const row = IDIOMS[indexes[i]];
      if (state.used.has(row[0])) continue;
      out.push(localEntry(row[0]));
    }
    const extraIndexes = EXTRA_BY_FIRST_PINYIN.get(base) || [];
    for (let i = 0; i < extraIndexes.length; i++) {
      const entry = extraIndexes[i];
      if (state.used.has(entry.word)) continue;
      out.push(entry);
    }
    return out;
  }

  async function networkCandidates(char, page, pageSize) {
    const controller = new AbortController();
    const timer = setTimeout(function () {
      controller.abort();
    }, 4500);
    try {
      const url =
        "https://api.timelessq.com/idiom/relay?wd=" +
        encodeURIComponent(char) +
        "&page=" +
        page +
        "&pageSize=" +
        pageSize;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: "application/json" }
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const json = await res.json();
      if (json.errno !== 0) throw new Error(json.errmsg || "api error");
      const data = json.data || {};
      const list = (data.data || []).map(netEntry).filter(function (entry) {
        return (
          entry.word &&
          entry.word.length === 4 &&
          !state.used.has(entry.word) &&
          matchesMode(entry)
        );
      });
      return {
        list: list,
        totalPages: data.totalPages || 1,
        online: true
      };
    } catch (err) {
      return { list: [], totalPages: 1, online: false };
    } finally {
      clearTimeout(timer);
    }
  }

  function setSource(online) {
    state.online = online;
    el.sourceBadge.classList.toggle("online", online);
    el.sourceText.textContent = online ? "在线词库" : "本地词库";
  }

  let toastTimer = null;

  function toast(message, isError) {
    el.toast.textContent = message;
    el.toast.classList.toggle("error", !!isError);
    el.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.toast.classList.remove("show");
    }, 2600);
  }

  function sampleN(array, n) {
    const copy = array.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy.slice(0, n);
  }

  function chooseHints(pool, n) {
    const fresh = pool.filter(function (entry) {
      return !state.previousHints.has(entry.word);
    });
    const chosen = sampleN(fresh, Math.min(n, fresh.length));
    if (chosen.length < n) {
      const rest = pool.filter(function (entry) {
        return chosen.indexOf(entry) === -1;
      });
      chosen.push.apply(chosen, sampleN(rest, n - chosen.length));
    }
    return chosen;
  }

  function renderCurrent() {
    const last = state.chain[state.chain.length - 1];
    el.currentWord.textContent = last ? last.word : "—";
    el.currentPinyin.textContent = last ? last.pinyin : "";
    el.currentMeaning.textContent = last
      ? last.meaning || "这个成语暂时没有收录释义。"
      : "";
    const tail = currentTail();
    el.tailChar.textContent = tail || "—";

    if (!tail) {
      el.submitHint.textContent = "输入一个四字成语";
      el.tailPromptPrefix.textContent = "请以";
      el.tailPromptSuffix.textContent = "开头";
    } else {
      el.submitHint.textContent =
        "以「" + tail + "」(" + currentTailPinyin() + ") 的同音字开头";
      el.tailPromptPrefix.textContent = "请以";
      el.tailPromptSuffix.textContent = "的同音字开头";
    }
    el.chainCount.textContent = String(Math.max(0, state.chain.length - 1));
  }

  function renderTimeline() {
    el.timeline.innerHTML = state.chain
      .map(function (entry, i) {
        const isCurrent = i === state.chain.length - 1;
        return (
          '<li class="timeline-item' +
          (isCurrent ? " current" : "") +
          '" data-index="' +
          i +
          '">' +
          '<button class="timeline-card" type="button">' +
          '<span><span class="word">' +
          esc(entry.word) +
          '</span><span class="pinyin">' +
          esc(entry.pinyin) +
          "</span></span>" +
          '<span class="timeline-index">' +
          (i + 1) +
          "</span>" +
          "</button>" +
          "</li>"
        );
      })
      .join("");
  }

  function renderHints() {
    hideHintTooltip();
    if (!state.hints.length) {
      el.hintStatus.textContent = "暂时没有找到合适的词，换个思路试试。";
      el.hintList.innerHTML = "";
      return;
    }
    el.hintList.innerHTML = state.hints
      .map(function (entry, i) {
        return (
          '<article class="hint-card" tabindex="0" role="button" aria-expanded="false" data-index="' +
          i +
          '">' +
          '<div class="hint-top">' +
          "<div>" +
          '<span class="hint-word">' +
          esc(entry.word) +
          "</span>" +
          '<p class="hint-pinyin">' +
          esc(entry.pinyin) +
          "</p>" +
          "</div>" +
          '<span class="chevron"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></span>' +
          "</div>" +
          "</article>"
        );
      })
      .join("");
  }

  function hintTooltipHTML(entry) {
    return (
      '<span class="hint-pop-word">' +
      esc(entry.word) +
      "</span>" +
      '<span class="hint-pop-pinyin">' +
      esc(entry.pinyin) +
      "</span>" +
      '<div class="hint-pop-line"><span class="hint-pop-label">释义</span>　' +
      esc(entry.meaning || "暂无释义") +
      "</div>"
    );
  }

  let hintTooltip = null;

  function ensureHintTooltip() {
    if (!hintTooltip) {
      hintTooltip = document.createElement("div");
      hintTooltip.className = "hint-pop";
      hintTooltip.setAttribute("role", "tooltip");
      hintTooltip.hidden = true;
      document.body.appendChild(hintTooltip);
    }
    return hintTooltip;
  }

  function hideHintTooltip() {
    if (hintTooltip) {
      hintTooltip.hidden = true;
      hintTooltip.removeAttribute("data-card-index");
    }
    el.hintList
      .querySelectorAll(".hint-card[aria-expanded='true']")
      .forEach(function (card) {
        card.setAttribute("aria-expanded", "false");
      });
  }

  function toggleHintPop(card, entry) {
    const tooltip = ensureHintTooltip();
    if (
      !tooltip.hidden &&
      tooltip.getAttribute("data-card-index") === card.dataset.index
    ) {
      hideHintTooltip();
      return;
    }

    tooltip.innerHTML = hintTooltipHTML(entry);
    const rect = card.getBoundingClientRect();
    const width = Math.min(380, Math.max(280, rect.width));
    let left = rect.left;
    if (left + width > window.innerWidth - 12) {
      left = window.innerWidth - width - 12;
    }
    if (left < 12) left = 12;

    tooltip.style.left = left + "px";
    tooltip.style.width = width + "px";
    tooltip.setAttribute("data-card-index", card.dataset.index);
    tooltip.hidden = false;
    el.hintList
      .querySelectorAll(".hint-card[aria-expanded='true']")
      .forEach(function (c) {
        if (c !== card) c.setAttribute("aria-expanded", "false");
      });
    card.setAttribute("aria-expanded", "true");

    const tipHeight = tooltip.offsetHeight;
    let top = rect.bottom + 8;
    if (top + tipHeight > window.innerHeight - 8) {
      top = rect.top - tipHeight - 8;
    }
    if (top < 8) top = 8;
    tooltip.style.top = top + "px";
  }

  function showHints(list) {
    state.hints = list || [];
    el.hintsArea.hidden = false;
    renderHints();
    el.hintsArea.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function loadHints() {
    if (state.hintsBusy) return;
    state.hintsBusy = true;
    try {
      const char = currentTail();
      if (!char) return;
      showHints([]);
      el.hintStatus.textContent = "正在联网查找…";

      let pool = [];
      let online = false;

      if (window.navigator.onLine !== false) {
        const pageA = await networkCandidates(char, state.hintPage, 40);
        online = pageA.online;
        pool = pool.concat(pageA.list);
        state.hintTotalPages = pageA.totalPages || 1;

        if (online && pool.length < 12 && state.hintTotalPages > 1) {
          const nextPage =
            state.hintPage >= state.hintTotalPages ? 1 : state.hintPage + 1;
          const pageB = await networkCandidates(char, nextPage, 40);
          pool = pool.concat(pageB.list);
        }

        if (online) {
          state.hintPage =
            state.hintPage >= state.hintTotalPages ? 1 : state.hintPage + 1;
        }
      }

      setSource(online);
      pool = pool.concat(getLocalPool());

      const seen = new Set();
      pool = pool.filter(function (entry) {
        if (seen.has(entry.word)) return false;
        seen.add(entry.word);
        return true;
      });

      if (!pool.length) {
        state.hints = [];
        renderHints();
        return;
      }

      const ranked = pool
        .map(function (entry) {
          return { entry: entry, score: rank(entry) };
        })
        .sort(function (a, b) {
          return b.score - a.score;
        })
        .map(function (item) {
          return item.entry;
        });

      const commonPool = ranked.filter(function (entry) {
        return COMMON[entry.word];
      });
      const restPool = ranked.filter(function (entry) {
        return !COMMON[entry.word];
      });
      const PRACTICAL_MIN = 3;
      const selectionPool =
        commonPool.length >= PRACTICAL_MIN
          ? commonPool
          : commonPool.concat(restPool).slice(0, PRACTICAL_MIN);

      state.hints = chooseHints(selectionPool, 10);
      state.previousHints = new Set(state.hints.map(function (entry) {
        return entry.word;
      }));
      renderHints();

      if (online) {
        el.hintStatus.textContent =
          "已从在线 + 本地词库选出 " + state.hints.length + " 个实用候选，点更新换一批。";
      } else {
        el.hintStatus.textContent =
          "网络未命中，已从本地词库选出 " + state.hints.length + " 个实用候选。";
      }
    } finally {
      state.hintsBusy = false;
    }
  }

  function commit(entry) {
    hideHintTooltip();
    state.chain.push(entry);
    state.used.add(entry.word);
    state.hints = [];
    state.previousHints = new Set();
    el.hintsArea.hidden = true;
    el.input.value = "";
    renderCurrent();
    renderTimeline();
    toast("「" + entry.word + "」接上了！");
  }

  async function submitWord(raw) {
    const word = (raw || "").trim();
    if (!/^[\u4e00-\u9fff]{4}$/.test(word)) {
      toast("请输入一个四字成语", true);
      return;
    }
    if (state.used.has(word)) {
      toast("这个成语已经用过了", true);
      return;
    }
    let entry = localEntry(word);
    if (!entry && !state.lookupBusy) {
      state.lookupBusy = true;
      el.input.disabled = true;
      el.submitBtn.disabled = true;
      el.hintBtn.disabled = true;
      el.refreshHintsBtn.disabled = true;
      el.restartBtn.disabled = true;
      el.submitHint.textContent = "正在联网查询「" + word + "」…";
      entry = await lookupOnline(word);
      state.lookupBusy = false;
      el.input.disabled = false;
      el.submitBtn.disabled = false;
      el.hintBtn.disabled = false;
      el.refreshHintsBtn.disabled = false;
      el.restartBtn.disabled = false;
      renderCurrent();
      if (!entry) {
        toast("本地和在线词库都没有找到「" + word + "」", true);
        return;
      }
      setSource(true);
    }
    if (!entry) {
      toast("正在联网查询，请稍候再试", true);
      return;
    }
    if (!matchesMode(entry)) {
      const tail = currentTail();
      toast(
        "请接一个与「" + tail + "」(" + currentTailPinyin() + ") 同音的字开头",
        true
      );
      return;
    }
    commit(entry);
  }

  function restart() {
    const starter = pickStarter();
    if (!starter) {
      toast("词库不可用，无法开局，请刷新页面", true);
      return;
    }
    state.chain = [starter];
    state.used = new Set([starter.word]);
    state.hints = [];
    state.previousHints = new Set();
    state.hintPage = 1;
    state.hintTotalPages = 1;
    el.hintsArea.hidden = true;
    el.input.value = "";
    setSource(false);
    renderCurrent();
    renderTimeline();
    toast("已重新开局，从「" + starter.word + "」开始");
  }

  el.form.addEventListener("submit", function (event) {
    event.preventDefault();
    submitWord(el.input.value);
  });

  el.hintBtn.addEventListener("click", loadHints);
  el.refreshHintsBtn.addEventListener("click", loadHints);
  el.restartBtn.addEventListener("click", restart);

  document.addEventListener("keydown", function (event) {
    if (event.code !== "Space" || event.isComposing) return;
    const target = event.target;
    if (target && target.closest && target.closest(".hint-card")) {
      return;
    }
    if (
      target &&
      (target.isContentEditable ||
        (target.tagName && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)))
    ) {
      return;
    }
    event.preventDefault();
    loadHints();
  });

  let hintClickTimer = null;

  el.hintList.addEventListener("click", function (event) {
    const card = event.target.closest(".hint-card");
    if (!card) return;
    const index = Number(card.dataset.index);
    const entry = state.hints[index];
    if (!entry) return;
    if (hintClickTimer) {
      clearTimeout(hintClickTimer);
      hintClickTimer = null;
    }
    hintClickTimer = setTimeout(function () {
      toggleHintPop(card, entry);
      hintClickTimer = null;
    }, 260);
  });

  el.hintList.addEventListener("dblclick", function (event) {
    const card = event.target.closest(".hint-card");
    if (!card) return;
    if (hintClickTimer) {
      clearTimeout(hintClickTimer);
      hintClickTimer = null;
    }
    const index = Number(card.dataset.index);
    const entry = state.hints[index];
    if (entry) {
      hideHintTooltip();
      commit(entry);
    }
  });

  el.hintList.addEventListener("keydown", function (event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    const card = event.target.closest(".hint-card");
    if (!card) return;
    event.preventDefault();
    const index = Number(card.dataset.index);
    const entry = state.hints[index];
    if (!entry) return;
    if (event.key === "Enter") {
      hideHintTooltip();
      commit(entry);
    } else {
      toggleHintPop(card, entry);
    }
  });

  document.addEventListener("click", function (event) {
    if (
      !event.target.closest(".hint-card") &&
      !event.target.closest(".hint-pop")
    ) {
      hideHintTooltip();
    }
  });

  window.addEventListener("scroll", hideHintTooltip, true);

  function hideTimelinePop() {
    el.timeline.querySelectorAll(".timeline-pop").forEach(function (pop) {
      pop.remove();
    });
  }

  function openTimelinePop(item) {
    const entry = state.chain[Number(item.dataset.index)];
    if (!entry) return;
    const pop = document.createElement("div");
    pop.className = "timeline-pop";
    pop.innerHTML =
      '<span class="pop-word">' +
      esc(entry.word) +
      "</span>" +
      '<span class="pop-pinyin">' +
      esc(entry.pinyin) +
      "</span>" +
      '<div class="pop-line"><span class="pop-label">释义</span>　' +
      esc(entry.meaning || "暂无释义") +
      "</div>" +
      (entry.example
        ? '<div class="pop-line"><span class="pop-label">例句</span>　' +
          esc(entry.example) +
          "</div>"
        : "");
    item.appendChild(pop);
  }

  el.timeline.addEventListener("click", function (event) {
    const item = event.target.closest(".timeline-item");
    if (!item) return;
    const alreadyOpen = item.querySelector(".timeline-pop");
    hideTimelinePop();
    if (!alreadyOpen) {
      openTimelinePop(item);
    }
  });

  window.addEventListener("scroll", hideTimelinePop, true);
  window.addEventListener("resize", hideTimelinePop);

  // 全局错误兜底：任何未捕获错误都显示出来，避免再次出现“静默打不开”的现象。
  window.addEventListener("error", function (event) {
    try {
      if (event && event.message) {
        el.submitHint.textContent = "出错了：" + event.message;
        el.hintStatus.textContent = "页面遇到问题，请把这条信息发给开发者：" + event.message;
      }
    } catch (e) {
      /* ignore */
    }
  });

  renderCurrent();
  restart();
})();
