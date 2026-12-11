sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/ui/model/json/JSONModel",
  "sap/m/Table",
  "sap/m/Column",
  "sap/m/ColumnListItem",
  "sap/m/Text",
  "sap/m/MessageToast",
  "../chat/ChatPanel",
  "../chat/markdown"
], function (Controller, JSONModel, Table, Column, ColumnListItem, Text, MessageToast, ChatPanel, markdown) {
  "use strict";

  /** POST JSON to a CAP REST action; resolves with the parsed body or rejects with Error(message). */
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
    });
  }

  /** JSON Schema property → "string", "array<string>", "string (A | B)" … */
  function typeLabel(def) {
    if (!def) { return "any"; }
    var t = def.type || (def.anyOf ? "anyOf" : "any");
    if (t === "array") { t = "array<" + ((def.items && (def.items.type || "object")) || "any") + ">"; }
    var enums = def.enum || (def.items && def.items.enum);
    return enums ? t + " (" + enums.join(" | ") + ")" : t;
  }

  /** A useful starting value for a parameter. */
  function exampleFor(name, def) {
    def = def || {};
    if (def.enum) { return def.enum[0]; }
    if (def.type === "array") { return def.items && def.items.enum ? [def.items.enum[0]] : []; }
    if (def.type === "object") { return {}; }
    if (def.type === "number" || def.type === "integer") { return 0; }
    if (def.type === "boolean") { return false; }
    if (/cql|statement|query/i.test(name + " " + (def.description || ""))) { return "SELECT externalCode, externalName, unit FROM TimeTypes"; }
    return "";
  }

  return Controller.extend("mcp.ai.client.controller.App", {

    onInit: function () {
      var ds = this.getOwnerComponent().getManifestEntry("/sap.app/dataSources");
      this._mcpUrl = ds.mcpService.uri.replace(/\/$/, "");
      this._model = new JSONModel({
        url: "", instructions: "", tools: [], selected: null, argsText: "{}",
        result: null, resultView: "text", busy: false,
        status: { type: "Information", text: "Connecting to the MCP server…" }
      });
      this.getView().setModel(this._model, "insp");

      // The AI Chat tab: the same self-contained panel that's embedded in the Leave Manager app
      this.byId("chatHost").addItem(ChatPanel.create({ serviceUrl: ds.chatService.uri, title: "AI Chat (LLM + MCP)" }));

      this._loadTools(false);
    },

    /** Formatter: escaped text inside a <pre>. */
    preHtml: function (text) {
      return "<pre class=\"mcpPre\">" + markdown.escapeHtml(text || "") + "</pre>";
    },

    // ------------------------------------------------------------ tool discovery
    onRefresh: function () { this._loadTools(true); },

    _loadTools: function (refresh) {
      var m = this._model;
      m.setProperty("/status", { type: "Information", text: "Connecting to the MCP server…" });
      post(this._mcpUrl + "/listTools", { refresh: refresh }).then(function (data) {
        var tools = (data.tools || []).map(function (t) {
          var props = (t.inputSchema && t.inputSchema.properties) || {};
          var required = (t.inputSchema && t.inputSchema.required) || [];
          return Object.assign({}, t, {
            shortDescription: (t.description || "").split(/\.\s|\n/)[0],
            schemaRows: Object.keys(props).map(function (k) {
              return { name: k, type: typeLabel(props[k]), required: required.indexOf(k) !== -1, description: props[k].description || "" };
            })
          });
        });
        var allowed = tools.filter(function (t) { return t.allowed; }).length;
        m.setProperty("/url", data.url);
        m.setProperty("/instructions", data.instructions || "(the server sent no instructions)");
        m.setProperty("/tools", tools);
        m.setProperty("/selected", null);
        m.setProperty("/result", null);
        this.byId("toolList").removeSelections(true);
        m.setProperty("/status", { type: "Success", text: "Connected: " + tools.length + " tools, " + allowed + " callable (read-only)" });
        if (refresh) { MessageToast.show("Tools reloaded"); }
      }.bind(this)).catch(function (err) {
        m.setProperty("/tools", []);
        m.setProperty("/status", { type: "Error", text: err.message });
      });
    },

    // ------------------------------------------------------------ selection
    onSelectTool: function (oEvent) {
      var tool = oEvent.getParameter("listItem").getBindingContext("insp").getObject();
      this._model.setProperty("/selected", tool);
      this._model.setProperty("/result", null);
      this.onResetArgs();
    },

    /** Example arguments: required parameters, or the first ones when none are required. */
    onResetArgs: function () {
      var tool = this._model.getProperty("/selected");
      if (!tool) { return; }
      var schema = tool.inputSchema || {};
      var props = schema.properties || {};
      var keys = (schema.required && schema.required.length) ? schema.required : Object.keys(props).slice(0, 1);
      var args = {};
      keys.forEach(function (k) { args[k] = exampleFor(k, props[k]); });
      this._model.setProperty("/argsText", JSON.stringify(args, null, 2));
    },

    // ------------------------------------------------------------ invocation
    onInvoke: function () {
      var m = this._model;
      var tool = m.getProperty("/selected");
      var args;
      try {
        args = JSON.parse(m.getProperty("/argsText") || "{}");
        if (!args || typeof args !== "object" || Array.isArray(args)) { throw new Error("must be a JSON object"); }
      } catch (e) {
        MessageToast.show("Arguments are not valid JSON: " + e.message);
        return;
      }
      m.setProperty("/busy", true);
      var started = Date.now();
      post(this._mcpUrl + "/callTool", { name: tool.name, arguments: JSON.stringify(args) }).then(function (result) {
        this._showResult(result, Date.now() - started);
      }.bind(this)).catch(function (err) {
        m.setProperty("/result", { state: "Error", statusText: "Failed", text: err.message, json: err.message, hasTable: false });
        m.setProperty("/resultView", "text");
      }).finally(function () { m.setProperty("/busy", false); });
    },

    /** MCP CallToolResult → text view, JSON view and (if it holds records) a table view. */
    _showResult: function (result, ms) {
      var text = ((result && result.content) || [])
        .filter(function (c) { return c.type === "text"; })
        .map(function (c) { return c.text; }).join("\n\n");
      var rows = this._recordsOf(result);
      this._model.setProperty("/result", {
        state: result.isError ? "Error" : "Success",
        statusText: (result.isError ? "Tool error" : "OK") + " · " + ms + " ms" + (rows ? " · " + rows.length + " rows" : ""),
        text: text || "(no text content)",
        json: JSON.stringify(result, null, 2),
        hasTable: !!rows
      });
      this._model.setProperty("/resultView", rows ? "table" : "text");
      this._renderTable(rows || []);
    },

    /** Records from structuredContent ({ data: [...] }), an array, or OData-style { value: [...] }. */
    _recordsOf: function (result) {
      var candidates = [result && result.structuredContent];
      ((result && result.content) || []).forEach(function (c) {
        if (c.type === "text") { try { candidates.push(JSON.parse(c.text)); } catch (e) { /* not JSON */ } }
      });
      for (var i = 0; i < candidates.length; i++) {
        var c = candidates[i];
        var rows = Array.isArray(c) ? c : c && (Array.isArray(c.data) ? c.data : Array.isArray(c.value) ? c.value : null);
        if (rows && rows.length && typeof rows[0] === "object") { return rows; }
      }
      return null;
    },

    _renderTable: function (rows) {
      var box = this.byId("resultTableBox");
      box.destroyItems();
      if (!rows.length) { return; }
      var cols = [];
      rows.slice(0, 50).forEach(function (r) { Object.keys(r).forEach(function (k) { if (cols.indexOf(k) === -1) { cols.push(k); } }); });
      var cell = function (v) { return v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v); };
      box.addItem(new Table({
        fixedLayout: false,
        // setText (not constructor settings): values may contain "{...}", which UI5 would parse as a binding
        columns: cols.map(function (c) { return new Column({ header: new Text().setText(c) }); }),
        items: rows.map(function (r) {
          return new ColumnListItem({ cells: cols.map(function (c) { return new Text({ wrapping: false }).setText(cell(r[c])); }) });
        })
      }));
    }
  });
});
