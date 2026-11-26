import {
  App,
  Editor,
  MarkdownView,
  Plugin,
  PluginSettingTab,
  Setting,
  SettingDefinitionItem,
  TFile,
  FuzzySuggestModal,
  Notice,
} from "obsidian";
import { ConvertOptions, DEFAULT_CONVERT_OPTIONS, imageToTextArt } from "./converter";
import { renderArtBlock } from "./colorRenderer";

interface Img2TextSettings extends ConvertOptions {
  colorizePreview: boolean; // colorir usando a imagem original, se disponível no vault
  zoomPercent: number; // zoom padrão do visualizador (CSS scale do canvas)
  cellSize: number; // altura em px de cada célula de caractere no canvas colorido
  deleteOriginalAfterConvert: boolean; // move a imagem original pra lixeira após converter
}

const DEFAULT_SETTINGS: Img2TextSettings = {
  ...DEFAULT_CONVERT_OPTIONS,
  colorizePreview: true,
  zoomPercent: 55,
  cellSize: 14,
  deleteOriginalAfterConvert: false,
};

const IMAGE_EXT = ["png", "jpg", "jpeg", "gif", "bmp", "webp"];

// Reconhece ![[arquivo.png]] ou ![[arquivo.png|alias]] ou ![alt](caminho.png)
const WIKILINK_EMBED = /!\[\[([^\]|]+\.(?:png|jpe?g|gif|bmp|webp))(?:\|[^\]]*)?\]\]/i;
const MD_IMAGE_EMBED = /!\[[^\]]*\]\(([^)]+\.(?:png|jpe?g|gif|bmp|webp))\)/i;

function mimeFromExt(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "bmp":
      return "image/bmp";
    case "webp":
      return "image/webp";
    default:
      return "image/png";
  }
}

class ImagePickerModal extends FuzzySuggestModal<TFile> {
  constructor(app: App, private onPick: (file: TFile) => void) {
    super(app);
    this.setPlaceholder("Escolha uma imagem do vault...");
  }
  getItems(): TFile[] {
    return this.app.vault.getFiles().filter((f) => IMAGE_EXT.includes(f.extension.toLowerCase()));
  }
  getItemText(item: TFile): string {
    return item.path;
  }
  onChooseItem(item: TFile): void {
    this.onPick(item);
  }
}

export default class Img2TextPlugin extends Plugin {
  settings!: Img2TextSettings;

  async onload() {
    await this.loadSettings();

    this.addCommand({
      id: "convert-embed-at-cursor",
      name: "Converter imagem embutida (linha do cursor) em arte de texto",
      editorCallback: (editor: Editor) => this.convertEmbedAtCursor(editor),
    });

    this.addCommand({
      id: "convert-pick-image",
      name: "Converter imagem do vault em arte de texto (escolher arquivo)",
      editorCallback: (editor: Editor) => {
        new ImagePickerModal(this.app, (file) => {
          void this.insertConvertedArt(editor, file);
        }).open();
      },
    });

    this.registerMarkdownCodeBlockProcessor("text-art", async (source, el) => {
      await renderArtBlock(this, source, el);
    });

    // Menu de contexto do editor: botão direito numa linha com imagem embutida.
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor) => {
        const cursor = editor.getCursor();
        const line = editor.getLine(cursor.line);
        const match = WIKILINK_EMBED.exec(line) || MD_IMAGE_EMBED.exec(line);
        if (!match) return;
        menu.addItem((item) =>
          item
            .setTitle("Converter imagem em arte de texto")
            .setIcon("image")
            .setSection("img2text-art")
            .onClick(() => this.convertEmbedAtCursor(editor))
        );
      })
    );

    // Menu de contexto do explorador de arquivos: botão direito numa imagem do vault.
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFile) || !IMAGE_EXT.includes(file.extension.toLowerCase())) return;
        menu.addItem((item) =>
          item
            .setTitle("Converter em arte de texto (Image to Text Art)")
            .setIcon("image")
            .setSection("img2text-art")
            .onClick(() => this.convertFromExplorer(file))
        );
      })
    );

    this.addSettingTab(new Img2TextSettingTab(this.app, this));
  }

  async loadSettings() {
    const loaded = (await this.loadData()) as Partial<Img2TextSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded ?? {});
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  private resolveImageFile(rawPath: string, sourcePath: string): TFile | null {
    const decoded = decodeURIComponent(rawPath);
    const dest = this.app.metadataCache.getFirstLinkpathDest(decoded, sourcePath);
    if (dest) return dest;
    const direct = this.app.vault.getAbstractFileByPath(decoded);
    return direct instanceof TFile ? direct : null;
  }

  async convertEmbedAtCursor(editor: Editor) {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) return;
    const cursor = editor.getCursor();
    const line = editor.getLine(cursor.line);

    let match = WIKILINK_EMBED.exec(line) || MD_IMAGE_EMBED.exec(line);
    if (!match) {
      new Notice("Nenhuma imagem embutida (![[...]] ou ![](...)) encontrada na linha do cursor.");
      return;
    }
    const linkPath = match[1];
    const file = this.resolveImageFile(linkPath, view.file?.path ?? "");
    if (!file) {
      new Notice(`Não encontrei o arquivo de imagem: ${linkPath}`);
      return;
    }

    const { block, baked } = await this.convertFile(file);
    let replaced = await this.replaceAllEmbedsOfFile(file, block);
    if (replaced === 0) {
      // segurança: se por algum motivo a varredura não achou nada, ao menos troca a linha do cursor
      const from = { line: cursor.line, ch: match.index };
      const to = { line: cursor.line, ch: match.index + match[0].length };
      editor.replaceRange(block, from, to);
      replaced = 1;
    }
    new Notice(`Imagem convertida: ${file.name} (${replaced} embed(s) substituído(s))`);
    await this.maybeDeleteOriginal(file, baked);
  }

  async insertConvertedArt(editor: Editor, file: TFile) {
    const { block, baked } = await this.convertFile(file);
    const replaced = await this.replaceAllEmbedsOfFile(file, block);
    if (replaced === 0) {
      editor.replaceSelection(block);
    }
    new Notice(`Imagem convertida: ${file.name} (${replaced > 0 ? replaced + " embed(s) substituído(s)" : "inserida no cursor"})`);
    await this.maybeDeleteOriginal(file, baked);
  }

  async convertFromExplorer(file: TFile) {
    const { block, baked } = await this.convertFile(file);
    const replaced = await this.replaceAllEmbedsOfFile(file, block);
    if (replaced > 0) {
      new Notice(`Imagem convertida: ${file.name} (${replaced} embed(s) substituído(s) no vault)`);
      await this.maybeDeleteOriginal(file, baked);
      return;
    }
    // a imagem não estava embutida em nenhuma nota: insere no cursor ativo
    const active = this.app.workspace.activeEditor?.editor
      ?? this.app.workspace.getActiveViewOfType(MarkdownView)?.editor;
    if (!active) {
      new Notice("Abra uma nota e posicione o cursor onde quer inserir a arte de texto.");
      return;
    }
    active.replaceSelection(block);
    new Notice(`Imagem convertida: ${file.name} (inserida no cursor — não estava embutida em nenhuma nota)`);
    await this.maybeDeleteOriginal(file, baked);
  }

  // Encontra todas as ocorrências de ![[arquivo]] / ![alt](arquivo) que apontam
  // para `file`, em qualquer nota do vault (via resolvedLinks + a nota ativa,
  // caso o link ainda não tenha sido indexado), e troca cada uma por `block`.
  // Evita deixar embeds "órfãos" (apontando pra um arquivo já excluído) em
  // notas diferentes daquela onde a conversão foi disparada.
  private findEmbedMatches(content: string, sourcePath: string, file: TFile): { start: number; end: number }[] {
    const matches: { start: number; end: number }[] = [];
    for (const re of [WIKILINK_EMBED, MD_IMAGE_EMBED]) {
      const g = new RegExp(re.source, "gi");
      let m: RegExpExecArray | null;
      while ((m = g.exec(content))) {
        const target = this.resolveImageFile(m[1], sourcePath);
        if (target && target.path === file.path) {
          matches.push({ start: m.index, end: m.index + m[0].length });
        }
      }
    }
    matches.sort((a, b) => a.start - b.start);
    return matches;
  }

  private async replaceAllEmbedsOfFile(file: TFile, block: string): Promise<number> {
    let total = 0;
    const activeFile = this.app.workspace.getActiveFile();
    const activeEditor = this.app.workspace.activeEditor?.editor
      ?? this.app.workspace.getActiveViewOfType(MarkdownView)?.editor;

    const candidates = new Set<string>();
    const resolved = this.app.metadataCache.resolvedLinks;
    for (const sourcePath of Object.keys(resolved)) {
      if (resolved[sourcePath]?.[file.path]) candidates.add(sourcePath);
    }
    if (activeFile) candidates.add(activeFile.path); // cobre links ainda não indexados

    for (const path of candidates) {
      if (activeFile && path === activeFile.path && activeEditor) {
        const content = activeEditor.getValue();
        const matches = this.findEmbedMatches(content, path, file);
        if (!matches.length) continue;
        for (let i = matches.length - 1; i >= 0; i--) {
          const { start, end } = matches[i];
          activeEditor.replaceRange(block, activeEditor.offsetToPos(start), activeEditor.offsetToPos(end));
        }
        total += matches.length;
        continue;
      }
      const noteFile = this.app.vault.getAbstractFileByPath(path);
      if (!(noteFile instanceof TFile) || noteFile.extension !== "md") continue;
      const content = await this.app.vault.read(noteFile);
      const matches = this.findEmbedMatches(content, path, file);
      if (!matches.length) continue;
      let newContent = content;
      for (let i = matches.length - 1; i >= 0; i--) {
        const { start, end } = matches[i];
        newContent = newContent.slice(0, start) + block + newContent.slice(end);
      }
      await this.app.vault.modify(noteFile, newContent);
      total += matches.length;
    }
    return total;
  }

  private async maybeDeleteOriginal(file: TFile, baked: boolean) {
    if (!this.settings.deleteOriginalAfterConvert) return;
    if (!baked) {
      new Notice(
        `"${file.name}" não foi apagada: ligue também "Gravar cores no bloco" para poder excluir a imagem original com segurança.`
      );
      return;
    }
    try {
      await this.app.fileManager.trashFile(file);
      new Notice(`Imagem original movida para a lixeira: ${file.name}`);
    } catch (e) {
      new Notice(`Não consegui apagar "${file.name}": ${e}`);
    }
  }

  async convertFile(file: TFile): Promise<{ block: string; baked: boolean }> {
    const bytes = await this.app.vault.readBinary(file);
    const mime = mimeFromExt(file.path);
    const result = await imageToTextArt(bytes, mime, this.settings);
    const baked = !!result.colorHexLines;
    const header = `<!-- img2text src="${file.path}" cols=${result.columns} rows=${result.rows} mode=${this.settings.mode} baked=${baked} colorbits=16 -->`;
    let block = "```text-art\n" + header + "\n" + result.text;
    if (result.colorHexLines) {
      block += "\n#COLORS#\n" + result.colorHexLines.join("\n");
    }
    block += "\n```";
    return { block, baked };
  }
}

class Img2TextSettingTab extends PluginSettingTab {
  plugin: Img2TextPlugin;
  constructor(app: App, plugin: Img2TextPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  // Alimenta a busca global de configurações do Obsidian (1.13+) com os
  // mesmos campos renderizados em display() abaixo. display() continua
  // sendo quem efetivamente desenha a aba quando ela está aberta.
  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        type: "group",
        heading: "Image to Text Art",
        items: [
          {
            name: "Modo de conversão",
            desc: "Braille = muito mais detalhe por caractere. ASCII = visual clássico, menos detalhe.",
            control: {
              type: "dropdown",
              key: "mode",
              options: { braille: "Braille Unicode", ascii: "ASCII clássico" },
            },
          },
          {
            name: "Colunas (largura em caracteres)",
            desc: "Mais colunas = mais detalhe. Para fotos reais use 180–300+ (texto fica grande, mas o zoom do preview compensa).",
            control: { type: "number", key: "columns", min: 20, max: 2000 },
          },
          {
            name: "Inverter cores",
            desc: "Use se a imagem original for clara sobre fundo escuro.",
            control: { type: "toggle", key: "invert" },
          },
          {
            name: "Dithering (Floyd–Steinberg)",
            desc: "Recomendado: melhora muito a percepção de tons de cinza em fotos.",
            control: { type: "toggle", key: "dither" },
          },
          {
            name: "Gamma",
            desc: "1.0 = neutro. >1 escurece meios-tons, <1 clareia.",
            control: { type: "number", key: "gamma", min: 0.1, max: 5 },
          },
          {
            name: "Gravar cores no bloco (independente da imagem original)",
            desc: "Grava a cor de cada célula dentro do próprio bloco de texto (RGB565, ~4 caracteres/célula). Com isso ligado, você pode apagar a imagem original depois e a arte colorida continua funcionando. Aumenta o tamanho da nota.",
            control: { type: "toggle", key: "bakeColors" },
          },
          {
            name: "Excluir a imagem original após converter",
            desc: 'Move o arquivo de imagem para a lixeira do vault assim que a conversão terminar. Só exclui se "Gravar cores" estiver ligado.',
            control: { type: "toggle", key: "deleteOriginalAfterConvert" },
          },
        ],
      },
      {
        type: "group",
        heading: "Visualizador (preview)",
        items: [
          {
            name: "Colorir na pré-visualização",
            desc: "Recoloriza cada caractere com a cor real da imagem original (precisa que a imagem ainda esteja no vault).",
            control: { type: "toggle", key: "colorizePreview" },
          },
          {
            name: "Zoom padrão do visualizador (%)",
            desc: "Afastar a imagem (valores menores) costuma melhorar muito a leitura em fotos.",
            control: { type: "slider", key: "zoomPercent", min: 15, max: 200, step: 5 },
          },
          {
            name: "Tamanho da célula (px)",
            desc: "Resolução interna do canvas por caractere antes do zoom.",
            control: { type: "number", key: "cellSize", min: 6, max: 64 },
          },
        ],
      },
    ];
  }

  getControlValue(key: string): unknown {
    return (this.plugin.settings as unknown as Record<string, unknown>)[key];
  }

  setControlValue(key: string, value: unknown): void {
    (this.plugin.settings as unknown as Record<string, unknown>)[key] = value;
    void this.plugin.saveSettings();
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl).setName("Image to Text Art").setHeading();

    new Setting(containerEl)
      .setName("Modo de conversão")
      .setDesc("Braille = muito mais detalhe por caractere. ASCII = visual clássico, menos detalhe.")
      .addDropdown((d) =>
        d
          .addOption("braille", "Braille Unicode")
          .addOption("ascii", "ASCII clássico")
          .setValue(this.plugin.settings.mode)
          .onChange(async (v) => {
            this.plugin.settings.mode = v as "braille" | "ascii";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Colunas (largura em caracteres)")
      .setDesc("Mais colunas = mais detalhe. Para fotos reais use 180–300+ (texto fica grande, mas o zoom do preview compensa).")
      .addText((t) =>
        t.setValue(String(this.plugin.settings.columns)).onChange(async (v) => {
          const n = parseInt(v, 10);
          if (!isNaN(n) && n > 0) {
            this.plugin.settings.columns = n;
            await this.plugin.saveSettings();
          }
        })
      );

    new Setting(containerEl)
      .setName("Inverter cores")
      .setDesc("Use se a imagem original for clara sobre fundo escuro.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.invert).onChange(async (v) => {
          this.plugin.settings.invert = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Dithering (Floyd–Steinberg)")
      .setDesc("Recomendado: melhora muito a percepção de tons de cinza em fotos.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.dither).onChange(async (v) => {
          this.plugin.settings.dither = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Gamma")
      .setDesc("1.0 = neutro. >1 escurece meios-tons, <1 clareia.")
      .addText((t) =>
        t.setValue(String(this.plugin.settings.gamma)).onChange(async (v) => {
          const n = parseFloat(v);
          if (!isNaN(n) && n > 0) {
            this.plugin.settings.gamma = n;
            await this.plugin.saveSettings();
          }
        })
      );

    new Setting(containerEl)
      .setName("Gravar cores no bloco (independente da imagem original)")
      .setDesc("Grava a cor de cada célula dentro do próprio bloco de texto (RGB565, ~4 caracteres/célula). Com isso ligado, você pode apagar a imagem original depois e a arte colorida continua funcionando. Aumenta o tamanho da nota.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.bakeColors).onChange(async (v) => {
          this.plugin.settings.bakeColors = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Excluir a imagem original após converter")
      .setDesc("Move o arquivo de imagem para a lixeira do vault assim que a conversão terminar, deixando a nota só com texto. Só exclui se a conversão gravou as cores no bloco (\"Gravar cores\" ligado) — senão você perderia a cor sem poder recuperar, e o plugin avisa em vez de apagar.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.deleteOriginalAfterConvert).onChange(async (v) => {
          this.plugin.settings.deleteOriginalAfterConvert = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl).setName("Visualizador (preview)").setHeading();

    new Setting(containerEl)
      .setName("Colorir na pré-visualização")
      .setDesc("Recoloriza cada caractere com a cor real da imagem original (precisa que a imagem ainda esteja no vault). Essencial para fotos com pouco contraste.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.colorizePreview).onChange(async (v) => {
          this.plugin.settings.colorizePreview = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Zoom padrão do visualizador (%)")
      .setDesc("Afastar a imagem (valores menores) costuma melhorar muito a leitura em fotos.")
      .addSlider((s) =>
        s
          .setLimits(15, 200, 5)
          .setValue(this.plugin.settings.zoomPercent)
          .onChange(async (v) => {
            this.plugin.settings.zoomPercent = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Tamanho da célula (px)")
      .setDesc("Resolução interna do canvas por caractere antes do zoom. Não precisa mexer na maioria dos casos.")
      .addText((t) =>
        t.setValue(String(this.plugin.settings.cellSize)).onChange(async (v) => {
          const n = parseInt(v, 10);
          if (!isNaN(n) && n > 4) {
            this.plugin.settings.cellSize = n;
            await this.plugin.saveSettings();
          }
        })
      );
  }
}
