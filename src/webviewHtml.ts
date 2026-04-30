import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

let htmlCache: string | undefined;
let papaCache: string | undefined;

function loadHtmlTemplate(): string {
  if (!htmlCache) {
    const filePath = path.join(__dirname, '..', 'media', 'diff.html');
    htmlCache = fs.readFileSync(filePath, 'utf8');
  }
  return htmlCache;
}

function loadPapaParse(): string {
  if (!papaCache) {
    const filePath = path.join(__dirname, '..', 'media', 'vendor', 'papaparse.min.js');
    papaCache = fs.readFileSync(filePath, 'utf8');
  }
  return papaCache;
}

export function renderDiffHtml(webview: vscode.Webview): string {
  const nonce = Math.random().toString(36).slice(2);
  const template = loadHtmlTemplate();
  return template
    .replace(/\{\{CSP_SOURCE\}\}/g, webview.cspSource)
    .replace(/\{\{NONCE\}\}/g, nonce)
    .replace(/\{\{PAPAPARSE_JS\}\}/g, loadPapaParse());
}
