import { escapeHTML, icon, refreshDropdown } from "./shared.mjs";

export function createBookSourceSettings({ api, post, toast, preferences }) {
  const panel = document.getElementById("settings-source");
  let loading = false;
  const sources = [["zlibrary", "Z-Library", "library"], ["fanqie", "番茄小说", "pages"], ["arxiv", "arXiv", "scroll"]];
  function updateFolders(folders, values = {}) {
    for (const select of panel.querySelectorAll("[data-destination]")) {
      const provider = select.dataset.destination;
      const id = values[provider] ?? select.value;
      select.replaceChildren(...folders.map(f => new Option(f.name, f.id)), new Option("不放入文件夹", ""));
      select.value = folders.some(f => f.id === id) ? id : "";
      select.dataset.saved = select.value;
      refreshDropdown(select);
    }
  }

  async function changeFolder(event) {
    const select = event.target;
    const provider = select.dataset.destination;
    if (!provider) return;
    select.disabled = true;
    try {
      await post("/api/folders", { operation: "downloadFolder", provider, id: select.value });
      select.dataset.saved = select.value;
    } catch (error) {
      select.value = select.dataset.saved;
      toast(error.message, { kind: "error" });
    } finally {
      select.disabled = false;
      refreshDropdown(select);
    }
  }

  function commentSettings(config) {
    const section = panel.querySelector(".comment-settings");
    for (const input of section.querySelectorAll("input")) {
      const key = input.name, toggle = input.type === "checkbox";
      const field = toggle ? "checked" : "value";
      input[field] = config[key];
      input.onchange = async () => {
        if (!input.checkValidity()) {
          input.reportValidity();
          input[field] = config[key];
          return;
        }
        input.disabled = true;
        try {
          const values = await post("/api/book-source/comments/settings", {
            [key]: toggle ? input.checked : input.valueAsNumber,
          });
          config[key] = values[key];
          if (key === "download") syncDownloadButtons();
        } catch (error) {
          input[field] = config[key];
          toast(error.message, { kind:"error" });
        } finally {
          input.disabled = false;
        }
      };
    }
    const list = section.querySelector("[data-discussions]");
    function syncDownloadButtons() {
      for (const row of list.children) {
        const blocked = config.download === 0 && !row.dataset.status;
        const button = row.querySelector("button");
        button.disabled = blocked || row.dataset.stopping === "true";
        button.title = blocked ? "下载条数为 0" : "";
      }
    }
    let timer;
    async function progress() {
      clearTimeout(timer);
      if (!section.isConnected || panel.hidden) return;
      try {
        const { tasks } = await api("/api/book-source/comments");
        if (!section.isConnected) return;
        for (const task of tasks) {
          let row = [...list.children].find(el => el.dataset.book === task.id);
          if (!row) {
            row = document.createElement("div");
            row.dataset.book = task.id;
            row.className = "source-task-row";
            row.innerHTML = `<div class="source-task-info"><strong></strong><span role="status"></span></div>
              <button type="button" class="secondary-button"></button>`;
            row.querySelector("strong").textContent = task.title;
            list.append(row);
          }
          row.dataset.status = task.running ? "downloading" : "";
          row.style.setProperty("--download", 100 * task.done / task.total + "%");
          const label = row.querySelector("[role=status]");
          const prefix = task.stopping ? "暂停中" : task.running ? "下载中" : task.error || "";
          label.textContent = `${prefix} ${task.done} / ${task.total} 章`.trim();
          const button = row.querySelector("button");
          button.hidden = task.done === task.total;
          row.dataset.stopping = String(task.stopping);
          button.textContent = task.running ? "暂停" : task.done || task.error ? "继续下载" : "下载评论";
          button.onclick = async () => {
            clearTimeout(timer);
            button.disabled = true;
            try {
              await post("/api/book-source/comments/download", {
                action: task.running ? "pause" : "fill", book:task.id,
              });
            } catch (error) {
              toast(error.message, { kind:"error" });
            } finally {
              button.disabled = false;
              progress();
            }
          };
        }
        syncDownloadButtons();
        if (tasks.some(t => t.running)) timer = setTimeout(progress, 2000);
      } catch (error) {
        toast(error.message, { kind:"error" });
      }
    }
    progress();
  }

  async function show() {
    if (loading) return;
    loading = true;
    try {
      const config = await api("/api/book-source/settings");
      panel.innerHTML = `<section class="settings-section destinations">
        <h2>默认下载文件夹</h2>
        ${sources.map(([id, name, symbol]) => `<div class="setting-row">
          <span class="destination-provider"><span class="service-symbol">${icon(symbol)}</span>${name}</span>
          <select aria-label="${name} 下载文件夹" data-destination="${id}"></select>
        </div>`).join("")}
      </section>
      <section class="settings-section setting-row">
        <h2>番茄推荐</h2><button class="secondary-button" data-feed-preferences>推荐偏好</button>
      </section>
      <section class="settings-section comment-settings">
        <h2>番茄离线评论</h2>
        <label class="setting-row">显示条数<input name="display" type="number" min="1" step="1" required></label>
        <label class="setting-row">下载条数<input name="download" type="number" min="0" step="1" required></label>
        <label class="setting-row">气泡显示总数<input name="showCount" type="checkbox" role="switch" class="ui-switch"></label>
        <p>每段和每章分别计数。下载条数设为 0 可关闭后续下载。</p>
        <div data-discussions></div>
      </section>
      <form class="service-form"><div class="service-heading"><span class="service-symbol">${icon("search")}</span><div><h2>Z-Library</h2></div></div><fieldset><legend class="visually-hidden">书源账号</legend>
        <label class="service-field">邮箱<input name="email" type="email" required maxlength="320" autocomplete="username" value="${escapeHTML(config.email)}"></label>
        <label class="service-field">密码<input name="password" type="password" maxlength="4096" autocomplete="new-password" placeholder="${config.hasPassword ? "留空沿用原密码" : ""}"></label>
        <div class="service-actions"><button class="primary-button" type="submit">保存设置</button><button class="secondary-button" type="button" data-test ${config.hasPassword ? "" : "disabled"}>测试连接</button><a href="#/source">去找书</a></div></fieldset><p class="service-result" data-result role="status" aria-live="polite"></p></form>
        <div class="source-component" ${config.installed ? "hidden" : ""}><button class="secondary-button" data-install ${config.installed ? "hidden" : ""}>安装搜索组件</button></div>`;
      panel.querySelector("[data-feed-preferences]").onclick = () => preferences();
      commentSettings(config.comments || { display:20, download:20, showCount:true });
      updateFolders(config.folders || [], config.downloadFolders);
      panel.querySelector(".destinations").onchange = changeFolder;
      const form = panel.querySelector("form"),
        result = panel.querySelector("[data-result]");
      const message = (text, kind = "") => {
        result.textContent = text;
        result.dataset.kind = kind;
      };
      async function run(save) {
        form.querySelector("fieldset").disabled = true;
        message(save ? "正在保存…" : "连接中…");
        try {
          if (save) {
            await post("/api/book-source/settings", {
              email: form.elements.email.value,
              password: form.elements.password.value,
            });
            form.elements.password.value = "";
            toast("账号已保存。", { kind: "success" });
            loading = false;
            await show();
          } else {
            await post("/api/book-source/query", { operation: "test" });
            message("搜索可用", "success");
          }
        } catch (error) {
          message(error.message, "error");
        } finally {
          form.querySelector("fieldset").disabled = false;
        }
      }
      form.onsubmit = (event) => {
        event.preventDefault();
        run(true);
      };
      form.oninput = () => {
        message("未保存");
        form.querySelector("[data-test]").disabled = true;
      };
      form.querySelector("[data-test]").onclick = () => run(false);
      if (config.hasPassword || config.email) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "danger-button";
        remove.textContent = "退出账号";
        form.querySelector(".service-actions").append(remove);
        remove.onclick = async () => {
          form.querySelector("fieldset").disabled = true;
          try {
            await post("/api/book-source/settings", { removePassword: true });
            loading = false;
            await show();
            toast("已退出账号。", { kind: "success" });
          } catch (error) {
            message(error.message, "error");
          } finally {
            form.querySelector("fieldset").disabled = false;
          }
        };
      }
      panel.querySelector("[data-install]").onclick = async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          let task = await post("/api/book-source/install", {});
          while (task.status === "running") {
            button.textContent = "安装中…";
            await new Promise((resolve) => setTimeout(resolve, 1500));
            task = await api("/api/book-source/component");
          }
          if (task.status !== "ready")
            throw Error(task.error || "组件安装未完成。");
          button.hidden = true;
          panel.querySelector(".source-component").hidden = true;
        } catch (error) {
          button.textContent = "重新安装搜索组件";
          message(error.message, "error");
        } finally {
          button.disabled = false;
        }
      };
    } catch (error) {
      panel.textContent = error.message;
    } finally {
      loading = false;
    }
  }
  return { show, updateFolders };
}
