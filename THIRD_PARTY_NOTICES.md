# 页间的许可与第三方资源

## 适用范围

- **原创源码**　Copyright (c) 2026 ruxin123。页间独立编写的源码按 [MIT](LICENSE) 授权。此授权也适用于 [v0.5.38](https://github.com/ruxin123/page-between/tree/v0.5.38) 中的页间原创源码。复制或分发时保留版权和许可声明。
- **macOS 组合程序**　[导入模块](book_import.py)直接调用 GPL-3.0-only 的 `mobi`。含该模块的页间组合程序按 [GNU GPL 第 3 版](docs/licenses/GPL-3.0.txt) 分发，允许依照该协议使用、修改和再分发，不提供担保。单独复用页间原创部分时仍可选用 MIT。
- **第三方组件**　下列代码、字体、模型、运行时与独立工具保留原许可、版权和署名。分发时请一并提供适用声明。项目许可不授予书籍内容、截图中的第三方材料、商标或外部服务的使用权。

## macOS 0.5.40 的源码与构建

[发布页](https://github.com/ruxin123/page-between/releases/tag/v0.5.40)提供普通版安装包、页间[对应源码 ZIP](https://github.com/ruxin123/page-between/archive/refs/tags/v0.5.40.zip)以及 `page-between-0.5.40-licenses-and-sources.zip`。附件补充许可原文、依赖版本及下列组件的源码。下载源码无需付费。

| 组件 | 随包用途 | 上游与许可 |
| --- | --- | --- |
| mobi 0.4.1 | MOBI、AZW 与 AZW3 导入 | [源码发行包](https://pypi.org/project/mobi/0.4.1/#files) · GPL-3.0-only，源自 KindleUnpack |
| Pandoc 2.19.2 | 独立命令行程序，转换文档和公式 | [源码](https://hackage.haskell.org/package/pandoc-2.19.2/pandoc-2.19.2.tar.gz) · [GPL-2.0-or-later 及所列例外](https://github.com/jgm/pandoc/blob/2.19.2/COPYRIGHT) |
| certifi 2026.11.20 | CA 证书包 | [源码发行包](https://pypi.org/project/certifi/2026.11.20/#files) · [MPL-2.0](https://www.mozilla.org/MPL/2.0/) |

构建 278 对应标签 [v0.5.40](https://github.com/ruxin123/page-between/tree/v0.5.40)。使用源码中的 [Python 依赖](requirements.txt)、[构建依赖](requirements-build.txt)、[构建脚本](scripts/build_app.py)与[打包脚本](scripts/package_release.py)，步骤见[从源码运行](README.md#从源码运行)。解压 GitHub 源码包后若无 Git 索引，可直接克隆仓库并检出标签 `v0.5.40`，构建脚本通过 `git ls-files` 选择资源。

## 随仓库分发的资源

| 资源                 | 上游                                                                      | 许可证文件                                                                                                         |
| -------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| PDF.js 5.6.205       | [Mozilla PDF.js](https://github.com/mozilla/pdf.js)                       | [Apache 2.0](assets/vendor/pdfjs-LICENSE.txt)                                                                      |
| PDF.js CMap          | 同上                                                                      | [CMap LICENSE](assets/vendor/cmaps/LICENSE)                                                                        |
| PDF.js 标准字体      | Foxit / Liberation                                                        | [Foxit](assets/vendor/standard_fonts/LICENSE_FOXIT)、[Liberation](assets/vendor/standard_fonts/LICENSE_LIBERATION) |
| PDF.js WASM 解码组件 | PDF.js、OpenJPEG、QCMS、JBIG2                                             | `assets/vendor/wasm/` 中对应的 LICENSE 文件                                                                        |
| 思源宋体             | [Adobe Source Han Serif](https://github.com/adobe-fonts/source-han-serif) | [SIL OFL](assets/fonts/han-serif-LICENSE.txt)                                                                      |
| 思源黑体             | [Adobe Source Han Sans](https://github.com/adobe-fonts/source-han-sans)   | [SIL OFL](assets/fonts/han-sans-LICENSE.txt)                                                                       |
| 霞鹜文楷             | [LXGW WenKai](https://github.com/lxgw/LxgwWenKai)                         | [SIL OFL](assets/fonts/wenkai-OFL.txt)                                                                             |
| Literata             | [Google Fonts Literata](https://github.com/googlefonts/literata)          | [SIL OFL](assets/fonts/literata-OFL.txt)                                                                           |
| Source Serif 4       | [Adobe Source Serif](https://github.com/adobe-fonts/source-serif)         | [SIL OFL](assets/fonts/source-serif-LICENSE.md)                                                                    |
| 番茄 App 正文读取与字体映射    | [Jees996/fanqie-novel-downloader](https://github.com/Jees996/fanqie-novel-downloader/tree/486f2844b1c5e5e113cb4f0abf46b75e995f0c4f) | [MIT](vendor/fanqie-LICENSE.txt) |

番茄相关代码位于 `vendor/fanqie_app.py` 与 `vendor/fanqie_titles.py`，页间调整了缓存、重试与错误处理。iPhone 在 [FanqieFont.swift](ios/PageBetween/Core/FanqieFont.swift) 中沿用网页字体字符映射，随包附上 [MIT 声明](ios/PageBetween/ThirdPartyLicenses/fanqie-LICENSE.txt)。`ReaderHanSerif` 等名称是页面内的 CSS 字体别名，没有修改字体文件中的作者信息。

Georgia 与系统字体使用操作系统已有字体，不随仓库分发。演示的抽象封面、插图、正文与 PDF 由本仓库脚本生成，不来自私人阅读资料。

## macOS 运行时和工具

普通版包含 Python 运行时、下列命令行程序和所需的动态库。可在应用包的 `Contents/Resources/Notices/` 查看声明，随仓库分发的字体和 PDF.js 声明在 `Contents/Resources/assets/`。0.5.40 的补充声明见上方下载附件。

- [CPython 3.12.9](https://www.python.org/downloads/release/python-3129/) 使用 PSF 许可及所附历史条款。[Node.js 22.22.1](https://github.com/nodejs/node/blob/v22.22.1/LICENSE) 使用 MIT 及所含库的独立条款。
- [Tesseract 5.5.0](https://github.com/tesseract-ocr/tesseract/tree/5.5.0) 与 [tessdata_fast 英语模型](https://github.com/tesseract-ocr/tessdata_fast/tree/4.1.0) 使用 Apache-2.0。Leptonica 采用 BSD-2-Clause，图像及压缩库另有声明。
- This software is based in part on the work of the Independent JPEG Group.
- Python 库包括 lxml、pypdf、Pillow、requests、cryptography 和 standard-imghdr 等。[pypdfium2](https://pypi.org/project/pypdfium2/5.14.0/) 及 PDFium 包含多份许可，请保留其构建许可目录。构建环境清单见 `python-packages.json`，其中也有仅用于构建或测试的依赖，许可原文见 `python/`。
- [PyInstaller](https://pyinstaller.org/en/stable/license.html) 提供引导程序的分发例外，应用仍须遵守各依赖的条款。

## iPhone 客户端

iPhone 采用独立的 Swift 实现。版本见 [SwiftPM 锁文件](ios/PageBetween.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved)。以下许可随客户端资源分发。

| 组件 | 许可文件 |
| --- | --- |
| Readium Swift Toolkit、GCDWebServer | BSD-3-Clause · [Readium](ios/PageBetween/ThirdPartyLicenses/swift-toolkit-LICENSE.txt) · [GCDWebServer](ios/PageBetween/ThirdPartyLicenses/GCDWebServer-LICENSE.txt) |
| DifferenceKit | [Apache-2.0](ios/PageBetween/ThirdPartyLicenses/DifferenceKit-LICENSE.txt) |
| Fuzi、SQLite.swift、SwiftSoup、Zip、Readium ZIPFoundation | [MIT 许可原文与各自署名](ios/PageBetween/ThirdPartyLicenses) |
| CryptoSwift | [自定义许可，要求署名和保留声明](ios/PageBetween/ThirdPartyLicenses/CryptoSwift-LICENSE.txt) |
| KaTeX、Marked | [KaTeX](ios/PageBetween/Web/vendor/katex-LICENSE) · [Marked](ios/PageBetween/Web/vendor/marked-LICENSE.md) |
| DOMPurify | [Apache-2.0 或 MPL-2.0](ios/PageBetween/Web/vendor/dompurify-LICENSE) |

This product includes software developed by the "Marcin Krzyzanowski" (http://krzyzanowskim.com/).

## 按需安装与外部服务

找书可按需安装 [rookslog/zlibrary-mcp](https://github.com/rookslog/zlibrary-mcp/tree/496a9290369e28c797af49caad832f7d542739f6)，通过 MCP 标准输入输出通信。上游使用 [MIT](https://github.com/rookslog/zlibrary-mcp/blob/496a9290369e28c797af49caad832f7d542739f6/LICENSE)，源码与许可保留在本机组件目录中。

MinerU 云解析、外部模型、翻译接口和书源服务遵循各自服务条款。用户书库、服务账号和密钥不随项目发布。
