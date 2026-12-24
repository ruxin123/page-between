# 页间 · 纸上行舟

一条红色书签从纸船上垂进湖里。打开书库，它和上次的阅读进度一起出现。进入正文后，大幅插图收起，纸船缩小，停在 TXT 章名下的两道水纹之间。

![纸页折成的小船行驶在蓝色湖面上，红色书签拖在船尾，远岸有松林和群山](../assets/paper-boat.png)

## 书库与封面

「继续阅读」卡片把书名、章节和按钮放在左侧的湖面留白里，窄窗时插图移到书名下方。第一次打开[空书库](screenshots/empty.png)时，同一处留白放的是导入入口。

| 封面视图 | 列表视图 |
| --- | --- |
| ![夜间书库的湖面纸船与八种配色的示例封面](screenshots/library-night.png) | ![列表中的小封面、作者和进度条](screenshots/library-list.png) |

有原封面的书继续显示原图。缺少封面时，[封面绘制代码](../ui/jacket.mjs)根据书名选择湖面、日食、山峰或芦苇图案，搭配八种颜色。图案在本机绘制，生成封面无需上传书名或书籍内容。

## 找书与导入

找书时，灯塔立在搜索栏右侧。导入自己的文件时，折纸变成了纸飞机。侧栏的帆船只占用文件夹下方的空位。

| 找书 | 导入 |
| --- | --- |
| ![灯塔与榜单示例，书目和评分为演示数据](screenshots/book-source-discovery.png) | ![导入抽屉中的纸飞机、红色尾迹和山谷](screenshots/import.png) |

## 阅读中的留白

![清纸主题下，目录底部有跨湖列车，章名下有纸船，纸面两侧有松林与湖边小屋](screenshots/reader.png)

- 页头的飞鸟和日月会给书名和工具让位。目录足够短时，底部能看到驶过石桥的红色列车。
- 细水纹出现在当前章节、书签行与主题卡片边缘。清纸、雾松、暮蓝、夜墨会同时改变山色和水色。
- TXT 章名下的纸船使用原有间距。EPUB 的装饰留在原书页面之外，PDF 保持原页。

| 暮蓝 · EPUB 原书 | 夜墨 · TXT 章节 |
| --- | --- |
| ![暮蓝纸面上的原书公式与表格，湖岸留在页外](screenshots/reader-epub.png) | ![夜间阅读时的月亮、石桥与窗灯](screenshots/reader-night.png) |

开发版在「设置 → 外观与排版」调整全局默认值。阅读时打开 **Aa → 阅读装饰**，可以单独设置当前书。按 **F** 进入[专注模式](screenshots/reader-focus.png)，按 **Esc** 返回。

| 全局排版样张 | 单本书阅读设置 |
| --- | --- |
| ![实时样张保留红色书签和底角水纹](screenshots/settings.png) | ![阅读主题下方的阅读装饰开关](screenshots/reader-settings.png) |

## 图像来源

[纸船原图](../assets/paper-boat.png)使用 ImageGen 生成。灯塔、列车、页边湖岸与纸船分隔线由[本地 SVG](../ui/lake.mjs)绘制，颜色与显隐规则见[界面样式](../layout.css)。界面截图取自示例书库。

<details>
<summary>纸船原图提示词</summary>

Create a single beautiful wide landscape illustration asset, a panoramic contemporary Japanese woodblock print for the dust jacket of a literary novel. Horizontal aspect ratio as wide as possible (3:1 ideal). Full bleed artwork all the way to edges. No text, no border, no lettering, no seals, no symbols or typography, no UI whatsoever. Composition must be strongly RIGHT WEIGHTED. The leftmost 40 percent is nearly empty very pale blue cloudy paper with at most the finest mist and faint ripples, reserved for future overlay. The right two thirds are lyrical, luminous and detailed. On the right at 72% x 57% a small but legible crisp folded ivory PAPER BOAT floating on a broad quiet blue lake, made out of the pages of an open book. One vivid red thin flowing bookmark ribbon trails to the left behind the boat on the water. Dark blue reflection. High above the boat at 76% x 27% a pale cream full moon, two or three delicate flying swallows silhouetted against the sky. Layered mountainous far shore on right edge, blue pine-clad cliffs tumbling into mist, silhouetted trees at extreme right. Ripples and wavelets in the bottom third with delicate fine carved linear marks in deep ultramarine and white, parallel ink hatching and subtle paper grain. Restrained palette of chalk white, faint periwinkle blue sky, faded powder blue, medium cornflower blue, and rich saturated indigo lapis blue shadows, with only the slim red ribbon as warm color. Calm, quiet, poetic, sophisticated premium hand-printed texture, artisanal ink, clouds, negative space, atmospheric depth. No humans, no sails, no buildings, no photorealism, no 3D render, no mockup.

</details>
