/**
 * ChatPanel – self-contained AI Chat UI (SAPUI5, Horizon theme).
 *
 * Portable on purpose: this "chat" folder (ChatPanel.js + markdown.js) is copied unchanged
 * into the Leave Manager app. It needs no view, fragment, i18n or CSS file: controls are
 * created in code, dependencies are relative ("./markdown") and the styles are injected
 * once at runtime.
 *
 * Usage:
 *   sap.ui.require(["<your/namespace>/chat/ChatPanel"], function (ChatPanel) {
 *     var chat = ChatPanel.create({ serviceUrl: "http://localhost:4005/rest/chat" });
 *     somePage.addContent(chat);           // the panel fills its parent's height
 *   });
 *
 * Talks to the CAP ChatService (REST):
 *   POST {serviceUrl}/providers → { providers[], defaultProvider }
 *   POST {serviceUrl}/ask       → { sessionId, reply (Markdown), refused, toolCalls[], provider, model }
 *   POST {serviceUrl}/reset
 */
sap.ui.define([
  "sap/m/VBox", "sap/m/HBox", "sap/m/OverflowToolbar", "sap/m/ToolbarSpacer", "sap/m/Title", "sap/m/Select",
  "sap/ui/core/Item", "sap/m/Input", "sap/m/Button", "sap/m/ScrollContainer", "sap/m/TextArea", "sap/m/Text",
  "sap/m/Panel", "sap/m/ObjectStatus", "sap/m/BusyIndicator", "sap/m/FlexItemData", "sap/ui/core/HTML",
  "sap/m/MessageToast", "./markdown"
], function (VBox, HBox, OverflowToolbar, ToolbarSpacer, Title, Select, Item, Input, Button, ScrollContainer,
  TextArea, Text, Panel, ObjectStatus, BusyIndicator, FlexItemData, HTML, MessageToast, markdown) {
  "use strict";

  var SUGGESTIONS = [
    "Which leave types exist?",
    "Which leave types are recorded in hours?",
    "Show all approved leaves in 2026 as a table",
    "Which employees have pending leave requests?"
  ];

  // Neutral Fiori Horizon styling, based on theme CSS variables (with fallbacks)
  var CSS = [
    ".mcpChat{height:100%;background:var(--sapBackgroundColor,#f5f6f7)}",
    ".mcpChatList{padding:1rem;gap:.75rem}",
    ".mcpChatRow{width:100%}",
    ".mcpChatBubble{max-width:min(48rem,88%);padding:.625rem .875rem;border-radius:.75rem;line-height:1.45;",
    "  font-family:var(--sapFontFamily);font-size:var(--sapFontSize,.875rem);color:var(--sapTextColor,#1d2d3e);overflow-wrap:anywhere}",
    ".mcpChatUser{background:var(--sapInformationBackgroundColor,#e1f4ff);border:1px solid var(--sapInformationBorderColor,#0070f2)}",
    ".mcpChatBot{background:var(--sapGroup_ContentBackground,#fff);border:1px solid var(--sapGroup_ContentBorderColor,#d9d9d9)}",
    ".mcpChatError{background:var(--sapErrorBackground,#ffeaf4);border:1px solid var(--sapErrorBorderColor,#e90b0b)}",
    ".mcpChatBot p{margin:.25rem 0}.mcpChatBot h3,.mcpChatBot h4,.mcpChatBot h5{margin:.5rem 0 .25rem;font-size:1rem}",
    ".mcpChatBot ul,.mcpChatBot ol{margin:.25rem 0;padding-left:1.25rem}",
    ".mcpChatBot code{font-family:var(--sapFontMonospaceFamily,monospace);background:var(--sapNeutralBackground,#eff1f2);padding:0 .25rem;border-radius:.25rem}",
    ".mcpChatBot pre{background:var(--sapNeutralBackground,#eff1f2);padding:.5rem;border-radius:.5rem;overflow:auto}",
    ".mcpMdTableWrap{overflow:auto;margin:.375rem 0}",
    ".mcpChatBot table{border-collapse:collapse;font-size:.8125rem}",
    ".mcpChatBot th,.mcpChatBot td{border:1px solid var(--sapList_BorderColor,#e5e5e5);padding:.25rem .5rem;text-align:left;white-space:nowrap}",
    ".mcpChatBot th{background:var(--sapList_HeaderBackground,#fff);font-weight:bold}",
    ".mcpChatTools{margin-top:.375rem}.mcpChatTools pre{font-size:.75rem;max-height:14rem;overflow:auto;margin:.25rem 0 .5rem;",
    "  background:var(--sapNeutralBackground,#eff1f2);padding:.375rem;border-radius:.375rem;white-space:pre-wrap}",
    ".mcpChatComposer{padding:.5rem 1rem 1rem;gap:.5rem;align-items:flex-end;background:var(--sapBackgroundColor,#f5f6f7)}",
    ".mcpChatWelcome{padding:1.5rem 1rem;gap:.5rem;align-items:center;text-align:center}",
    ".mcpChatChips{gap:.5rem;flex-wrap:wrap;justify-content:center}"
  ].join("");

  function injectCss() {
    if (document.getElementById("mcpChatCss")) { return; }
    var style = document.createElement("style");
    style.id = "mcpChatCss";
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  // Dynamic text is always set through setters, never through constructor settings:
  // UI5 parses "{...}" in constructor settings as binding syntax, so JSON or braces in
  // an answer would otherwise disappear.
  function html(content) { return new HTML({ sanitizeContent: false }).setContent(content); }
  function text(value) { return new Text({ renderWhitespace: true }).setText(value); }
  function status(value, state, icon) { return new ObjectStatus({ state: state, icon: icon }).setText(value); }

  /** POST JSON to the chat service; returns the parsed JSON or throws Error(message). */
  function post(url, body) {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body || {})
    }).then(function (res) {
      return res.text().then(function (text) {
        var data;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
        if (!res.ok) { throw new Error((data && data.error && data.error.message) || ("HTTP " + res.status)); }
        return data;
      });
    }, function () {
      throw new Error("The AI Chat service is not reachable at " + url.replace(/\/[^/]*$/, "") + ". Is it running?");
    });
  }

  function create(options) {
    injectCss();
    var serviceUrl = String((options && options.serviceUrl) || "/rest/chat").replace(/\/$/, "");
    var state = { sessionId: null, busy: false };

    // ------------------------------------------------------------- toolbar
    var providerSelect = new Select({ width: "13rem", tooltip: "LLM provider", change: onModelChanged });
    var modelInput = new Input({ width: "14rem", placeholder: "default model", tooltip: "Model (leave empty for the provider's default)", change: onModelChanged });
    var toolbar = new OverflowToolbar({
      content: [
        new Title({ text: (options && options.title) || "AI Chat", level: "H2" }),
        new ToolbarSpacer(),
        providerSelect,
        modelInput,
        new Button({ icon: "sap-icon://add", text: "New Chat", tooltip: "Start a new conversation", press: newChat })
      ]
    });

    // ------------------------------------------------------------- message list
    var list = new VBox({ renderType: "Bare" }).addStyleClass("mcpChatList");
    var scroller = new ScrollContainer({
      vertical: true, horizontal: false, height: "100%", content: [list],
      layoutData: new FlexItemData({ growFactor: 1, shrinkFactor: 1, minHeight: "0" })
    });

    // ------------------------------------------------------------- composer
    var input = new TextArea({
      width: "100%", rows: 2, growing: true, growingMaxLines: 6,
      placeholder: "Ask about leave types or employee leaves… (Enter to send, Shift+Enter for a new line)",
      layoutData: new FlexItemData({ growFactor: 1 })
    });
    input.attachBrowserEvent("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input.getValue()); }
    });
    var sendButton = new Button({ icon: "sap-icon://paper-plane", text: "Send", type: "Emphasized", press: function () { send(input.getValue()); } });
    var composer = new HBox({ renderType: "Bare", items: [input, sendButton] }).addStyleClass("mcpChatComposer");

    var root = new VBox({ renderType: "Bare", height: "100%", items: [toolbar, scroller, composer] }).addStyleClass("mcpChat");

    // ------------------------------------------------------------- rendering helpers
    function scrollToEnd() {
      setTimeout(function () {
        var dom = scroller.getDomRef();
        if (dom) { dom.scrollTop = dom.scrollHeight; }
      }, 50);
    }

    function row(bubble, mine) {
      list.addItem(new HBox({ justifyContent: mine ? "End" : "Start", items: [bubble] }).addStyleClass("mcpChatRow"));
      scrollToEnd();
    }

    function addUser(message) {
      row(new VBox({ items: [text(message)] }).addStyleClass("mcpChatBubble mcpChatUser"), true);
    }

    function addBot(data) {
      var items = [];
      if (data.refused) { items.push(status("Out of scope", "Warning", "sap-icon://message-warning")); }
      // markdown.toHtml escapes all input first, so the HTML is safe to render
      items.push(html("<div>" + markdown.toHtml(data.reply) + "</div>"));
      if (data.toolCalls && data.toolCalls.length) { items.push(toolTrace(data.toolCalls)); }
      row(new VBox({ items: items }).addStyleClass("mcpChatBubble mcpChatBot"), false);
    }

    function addError(message) {
      row(new VBox({ items: [status(message, "Error", "sap-icon://error")] })
        .addStyleClass("mcpChatBubble mcpChatError"), false);
    }

    /** Collapsible "which MCP tools were used" trace under an answer. */
    function toolTrace(calls) {
      var content = [];
      calls.forEach(function (c) {
        content.push(status(c.name + (c.ms != null ? "  (" + c.ms + " ms)" : ""),
          c.ok ? "Success" : "Error", c.ok ? "sap-icon://sys-enter-2" : "sap-icon://error"));
        content.push(html("<pre>" + markdown.escapeHtml("arguments: " + JSON.stringify(c.args, null, 2) +
          "\n\nresult:\n" + (c.error || c.preview || "")) + "</pre>"));
      });
      return new Panel({ expandable: true, expanded: false, backgroundDesign: "Transparent", content: content })
        .setHeaderText("MCP tools used: " + calls.map(function (c) { return c.name; }).join(", "))
        .addStyleClass("mcpChatTools");
    }

    function showWelcome() {
      list.destroyItems();
      state.welcome = new VBox({
        renderType: "Bare",
        items: [
          new Title({ text: "Ask me about SuccessFactors leave data", level: "H3" }),
          new Text({ text: "I answer questions about leave types and employee leave records by calling the MCP tools. I can only read data." }),
          new HBox({
            renderType: "Bare",
            items: SUGGESTIONS.map(function (s) { return new Button({ text: s, type: "Default", press: function () { send(s); } }); })
          }).addStyleClass("mcpChatChips")
        ]
      }).addStyleClass("mcpChatWelcome");
      list.addItem(state.welcome);
    }

    function setBusy(busy) {
      state.busy = busy;
      sendButton.setEnabled(!busy);
      input.setEnabled(!busy);
      if (busy) {
        state.busyRow = new HBox({ items: [new BusyIndicator({ size: "1rem", text: "Thinking…", customIconRotationSpeed: 1000 })] }).addStyleClass("mcpChatRow");
        list.addItem(state.busyRow);
        scrollToEnd();
      } else if (state.busyRow) {
        list.removeItem(state.busyRow);
        state.busyRow.destroy();
        state.busyRow = null;
      }
    }

    // ------------------------------------------------------------- actions
    function send(text) {
      text = (text || "").trim();
      if (!text || state.busy) { return; }
      if (state.welcome) { list.removeItem(state.welcome); state.welcome.destroy(); state.welcome = null; } // drop welcome card
      input.setValue("");
      addUser(text);
      setBusy(true);
      post(serviceUrl + "/ask", {
        sessionId: state.sessionId,
        message: text,
        provider: providerSelect.getSelectedKey() || null,
        model: modelInput.getValue().trim() || null
      }).then(function (data) {
        state.sessionId = data.sessionId;
        addBot(data);
      }).catch(function (err) {
        addError(err.message);
      }).finally(function () {
        setBusy(false);
        input.focus();
      });
    }

    function newChat() {
      if (state.sessionId) { post(serviceUrl + "/reset", { sessionId: state.sessionId }).catch(function () { /* ignore */ }); }
      state.sessionId = null;
      showWelcome();
    }

    function onModelChanged() {
      // A different provider/model means a new conversation (message formats differ)
      var p = providerSelect.getSelectedItem();
      modelInput.setPlaceholder((p && p.data("model")) || "default model");
      if (state.sessionId) { newChat(); MessageToast.show("Model changed: started a new chat"); }
    }

    function loadProviders() {
      post(serviceUrl + "/providers").then(function (data) {
        providerSelect.removeAllItems();
        (data.providers || []).forEach(function (p) {
          var item = new Item({ key: p.name, enabled: p.available }).setText(p.label + (p.available ? "" : " (not configured)"));
          item.data("model", p.model);
          item.setTooltip(p.available ? p.model : p.reason);
          providerSelect.addItem(item);
        });
        if (data.defaultProvider) { providerSelect.setSelectedKey(data.defaultProvider); }
        onModelChanged();
        if (!data.defaultProvider) {
          addError("No LLM provider is configured on the server. Add an API key (e.g. ANTHROPIC_API_KEY) to the .env of the MCP_AI_Client project and restart it.");
        }
      }).catch(function (err) { addError(err.message); });
    }

    showWelcome();
    loadProviders();
    return root;
  }

  return { create: create };
});
