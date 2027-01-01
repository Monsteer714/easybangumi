# EasyBangumi 解析引擎架构路线

日期：2026-12-07
状态：Phase 1–3 已实现（结构化解析器 + RSS/手动磁力接入 + 准入策略），Phase 4 可选项未做。
流程：parser 相关改动先在 [Parser Maintaining](https://github.com/users/Monsteer714/projects/2) 开 issue，PR 关联对应 issue。
参考：[Auto_Bangumi](https://github.com/EstrellaXD/Auto_Bangumi) 的 release parser / golden corpus / release policy 设计（MIT）。本文只借鉴设计，不复制代码。

## 1. 背景

结构化解析器已接入 RSS 与手动磁力；`identify.service.ts` 的
`parseReleaseName()` 仍用于下载管线中的文件名候选搜索。下面的旧实现描述保留作背景。

旧接口返回：

```ts
interface ParsedRelease {
  title: string
  normalizedTitle: string
  season: number | null
  episode: number | null
  resolution: string | null
  group: string | null
  year: number | null
}
```

这套实现已经暴露出几类问题：

- `1920x1080` 中的 `1920` 曾被当成发布年份，标题残留 `x1080`。
- `六四位元字幕组★标题★09★1920x1080★...` 曾无法识别集数，进入待审核。
- `Fate/Zero` 曾在中英标题候选逻辑里被拆成 `Fate`，可能匹配到错误的系列。
- `[01-12]`、`全12话`、`剧场版`、`OVA01`、`PV2`、`Complete Batch`
  目前大多得到 `episode=null`，统一进入 `NEEDS_REVIEW`；标题还会保留这些标记。
- 解析、匹配、准入混在同一条链路里。`episode=null` 同时表示“不是单集”、
  “解析失败”和“暂不支持”，无法区分。

继续在 `parseReleaseName()` 里追加正则，会让规则之间的顺序依赖越来越强。
下一步应当把解析结果结构化，并把“解析正确”与“是否允许入库”分开。

## 2. 目标与非目标

### 目标

1. 建立确定、可测试、可解释的发布名解析器。
2. 用结构化结果区分单集、范围、合集、剧场版、OVA/SP、PV/OP/ED 和未知。
3. 解析、目录匹配、入库准入三层分离。
4. 保持现有 RSS / 手动磁力调用方兼容，分阶段迁移。
5. 用真实语料、精确字段断言和属性测试防止回归。
6. 不新增生产依赖，不改变现有产品边界。

### 非目标

- 不引入 LLM、TMDB 或外部解析服务。
- 不实现批量/合集下载；解析器可以识别，但准入策略仍只自动导入单集。
- 不改变单档 HLS、字幕和弹幕边界。
- 不在第一阶段修改数据库结构。
- 不追求“所有发布名都能解析”；未知输入必须显式返回 `null` 或 `UNKNOWN`，
  不能猜成某一集。
- 不做通用 parser combinator 框架；只做当前产品需要的规则集。

## 3. 设计原则

1. **解析只回答“是什么”**
   - 标题、集数、季数、媒体类型、发布规格。
   - 不决定匹配哪个番剧，也不决定是否创建下载任务。

2. **匹配只回答“像哪部番”**
   - 用结构化标题候选查别名、本地目录和 Bangumi。
   - 低置信度或多候选时返回 `null`，由调用方转人工。

3. **准入只回答“能不能自动入库”**
   - 当前产品只自动导入“单集 + 正整数集数”。
   - 范围、合集、剧场版、OVA/SP、PV/OP/ED 转待审核或忽略。

4. **不确定就显式失败**
   - 解析失败返回 `null`，不使用 `"Unknown"` 作为标题。
   - 集数缺失就是 `null`，不默认第 1 集。
   - 媒体类型缺失就是 `unknown`，不默认 `episode`。

5. **按 span 消费，不对整串标题做全局 replace**
   - 每条规则只消费自己匹配到的字符。
   - 标题从剩余未消费文本重建。
   - 避免 `1920x1080` 被年份规则和分辨率规则互相污染。

6. **公开契约稳定**
   - golden corpus 只快照公开字段，不快照 `evidence` / `trace` 等内部诊断。
   - 新增字段必须同步更新契约和语料。

7. **兼容迁移**
   - 新解析器先作为独立模块实现，`parseReleaseName()` 保持旧返回结构。
   - 调用方逐个切换，任何一步都可以回退。

## 4. 总体架构

```text
raw release name
  → normalize
  → segment / span scan
  → rule observations (span consumption)
  → conflict resolution (field priority; optional candidates)
  → title reconstruction
  → ParsedRelease
      ├─ match layer → CatalogImportService → animeId + confidence
      └─ policy layer → import / review / ignore
  → optional ParseTrace (tests, admin preview)
```

模块边界：

```text
server/src/acquisitions/release/
├── types.ts          # ParsedRelease, MediaType, ReleaseKind
├── normalize.ts      # NFKC、全角括号、零宽字符、空白
├── segment.ts        # 括号/自由文本分段
├── parser.ts         # 规则收集、标题重建、parseRelease()
├── resolver.ts       # 可选：Phase 4 candidate/trace（当前未实现）
├── policy.ts         # 自动导入/待审核/忽略
├── match.ts          # 标题候选 → resolveByTitle，本地优先、Bangumi 回退
└── __fixtures__/
    └── release-title-golden.json
```

如果实现时发现文件过多，可以合并为：

```text
release-parser.ts       # types + normalize + segment + rules + parser
release-policy.ts       # policy
release-match.ts        # title candidates + match wrapper
```

但 `types`、`parser`、`policy`、`match` 的职责边界不应合并回一个函数。

## 5. 数据模型

```ts
export type MediaType =
  'episode' | 'movie' | 'ova' | 'oad' | 'special' | 'pv' | 'opening' | 'ending' | 'unknown'

export type ReleaseKind = 'single' | 'range' | 'batch' | 'collection'

export interface ParsedRelease {
  raw: string

  titleEn: string | null
  titleZh: string | null
  titleJa: string | null

  group: string | null
  season: number | null
  seasonRaw: string | null
  episode: number | null
  episodeEnd: number | null
  episodeTitle: string | null

  mediaType: MediaType
  releaseKind: ReleaseKind

  resolution: string | null
  source: string | null
  subtitle: string | null
  codecs: string[]
  audio: string[]
  container: string | null
  version: number | null
  year: number | null
  tags: string[]

  /** 内部诊断，不进入 golden snapshot。 */
  evidence: string[]
}
```

约定：

- `episodeEnd != null` 时必须有 `episode != null`。
- 数字必须是有限非负数；版本号必须是正整数。
- `titleEn/Zh/Ja` 至少有一个非空，否则解析返回 `null`。
- `evidence` 只用于日志、trace 和测试诊断，不作为业务字段。
- 标题候选由 `titleEn/Zh/Ja` 派生，不在结果里重复存储。

## 6. 解析管线

### 6.1 归一化

- Unicode `NFKC`。
- 全角括号 `【】` / `（）` 统一为 `[]` / `()` 参与扫描。
- `～`、`—`、`–` 在规则中按范围/分隔符处理。
- 去除零宽字符和控制字符。
- 保留原始字符串到 `raw`，标题重建使用归一化后的文本。

### 6.2 分段

按括号深度扫描：

```text
[Group] Title - 01 [1080p]
└ seg0 ┘ └ free ┘ └ seg2 ┘
```

每个 segment 记录：

- 原始文本、起止位置；
- 是否被括号包裹；
- 一个可变的 consumed mask。

规则只能消费自己命中的 span，不能删除整个 segment 的文本。

### 6.3 分组识别

按优先级识别：

1. 首个方括号 segment，且不像元数据（`S02E05`、`1080p`、年份、hash 等）。
2. `XXX字幕组★` / `XXX字幕組★` 前缀。
3. 连续多个方括号中，第一个像字幕组、后续也像字幕组的 segment。

保守策略：无法确定时 `group = null`，不要把标题的一部分误判为字幕组。仅由版本/压制标签
（如 `TV版`、`完全无修版`、`TV版&完全无修版`、`先行版`）组成的方括号属于元数据，不识别为字幕组。
季番前缀（`07月新番` / `新番`）同样属于元数据。

### 6.4 集数与季数

候选优先级从高到低：

| 优先级 | 规则                            | 例子                                       |
| ------ | ------------------------------- | ------------------------------------------ |
| 100    | `SxxExx` / `Season N Episode M` | `S02E05`                                   |
| 90     | 明确 `EP05` / `Episode 5`       | `EP05`                                     |
| 90     | 中文 `第05话` / `第5集`         | `第05话`                                   |
| 85     | `★` 分隔的纯数字 segment        | `★09★`                                     |
| 85     | 范围起点                        | `01-12`、`EP01~EP02`                       |
| 70     | 尾部/短横线/括号裸数字          | `Title - 05`、`[05]`、`标题 - 11 [简／繁]` |
| 70     | 复合括号集数取括号外数字        | `[12(60)]` → 12                            |

保护规则：

- `1800–2199` 的四位数字默认看作年份，除非有明确集数标记。
- `1920x1080`、`1920 x 1080`、`1920×1080` 中的数字不能当年份或集数。
- `12.5` 是半集，不是范围。
- `[12(60)]` 括号内的 `60` 是累计集数，不覆盖当集 `12`、不写成 `episodeEnd`。
- 自由文本中的短横线集数可在后续标签/别名前命中（`Title - 11 [简／繁]`、
  `Title - 12 END`）；紧贴前一个数字的短横线不当作新单集，避免拆分范围/日期。
- `Ranma 1/2`、`Fate/Zero`、`86`、`22/7` 不能被拆成集数或标题片段。
- 同一 segment 内多个候选按优先级和 span 长度裁决；低优先级候选被 shadow，
  不修改已选中的原子 claim。

季数规则：

- `S02`、`Season 2`、`第2季`、`第三季` / `第十二季`（中文数字）、`2nd Season`。
- `第三季后半` / `第三季前半` 的时段注释随季标记一起消费，`seasonRaw` 只保留
  `第三季`。
- 只写季不带集时保留 `seasonRaw`，`episode` 仍为 `null`。
- 中文季标记参与匹配，不能被标题候选丢弃；解析器、`seasonFromTitle()` 与
  `IdentifyService` 共用同一套中文数字季解析，避免目录季判断退回第 1 季。

### 6.5 媒体类型

| 标记                                | 类型          |
| ----------------------------------- | ------------- |
| `剧场版`、`Movie`、`Gekijouban`     | `movie`       |
| `OVA` / `OAD`                       | `ova` / `oad` |
| `SP`、`Special`、`特别篇`、`番外篇` | `special`     |
| `PV` / `CM`                         | `pv`          |
| `NCOP` / `OP`                       | `opening`     |
| `NCED` / `ED`                       | `ending`      |
| 明确集数或范围，且无上述标记        | `episode`     |
| 只有标题                            | `unknown`     |

规则必须区分“标记词在标题里”和“标记词是元数据”：

- `[Movie-Fan] Anime - 01`：`Movie` 是组名，类型仍是 `episode`。
- `The Movie Star Next Door - 03`：`Movie` 是标题一部分，类型仍是 `episode`。
- `剧场版 咒术迴战 0`：`0` 是标题数字，不是第 0 集。

### 6.6 发布形态

| 标记                                     | `releaseKind`          |
| ---------------------------------------- | ---------------------- |
| `01-12`、`EP01~EP02`、`全12话`（带起止） | `range` / `collection` |
| `Complete`、`Batch`、`合集`、`全集`      | `batch` / `collection` |
| 单集                                     | `single`               |
| 只有一部剧场版                           | `single`               |

范围/合集必须先于“尾部裸数字”规则裁决，避免 `01-12` 被当成第 12 集。

### 6.7 技术元数据

规则集：

- resolution：`720p`、`1080p`、`2160p`、`4K`、`1920x1080`
- source：`WEB-DL`、`WebRip`、`BDRip`、`BluRay`、`Baha`、`CR`、`Abema` 等
- subtitle：`简繁内封`、`简／繁` / `简/繁`（统一为 `简繁`）、`繁日双语`、`简日双语`、`CHS`、`CHT`、`GB`、`Big5`、`Multiple Subtitle`；`SRTx2`、`ASSx2`、`PGSx2` 等字幕格式标记作为技术元数据消费
- codecs：`HEVC`、`AVC`、`x264`、`x265`、`10bit`
- audio：`AAC`（含 `AAC2.0`）、`FLAC`、`DDP5.1`、`DDP2.0`、`Dual Audio`
- container：`MKV`、`MP4`
- version：`v2`、`v3`
- year：四位年份，排除分辨率和日期
- tags：日期（含 `2027年4月` 这类 `YYYY年M月` 放送注释）、文件大小、hash、字幕组招募、季番前缀（`07月新番` / `新番`）等

`YYYY年M月` 注释先作为日期 tag 消费，不写入 `year`；季内分段注释也只消费季标记与时段词。
季番前缀按块首匹配 `^\s*(?:★?\s*\d{1,2}\s*月新番\s*★?|★?\s*新番\s*★?)`（后接边界），
命中后从标题消费并写入 `tags`；`先行版` 等版本标签只从标题剥离，不写入 `tags`。

技术字段消费后，不再参与标题重建。

### 6.8 标题重建

1. 从每个 segment 的 residual 文本收集标题片段。
2. 按显式分隔符拆分：
   - `/`、`|`（两侧有空格），以及 `{...}` 别名块边界（块内以 `|` 分隔日/英/中别名）；
   - 裸 `/` 仅在紧邻两侧的文字片段系统不同且不是数字片段时拆分，例如
     `药屋少女的呢喃（药师少女的独语）/ Kusuriya no Hitorigoto` → 中文 + 英文；
     `Fate/Zero 中文标题` 不从斜杠拆分，`中文/English/薬屋のひとりごと` 会继续拆分右侧后续斜杠；
   - `_` 仅在两侧文字系统不同时拆分，例如 `青之芦苇_Ao Ashi` → `青之芦苇` + `Ao Ashi`；
   - 不按裸 `/` 拆 `Fate/Zero`，也不拆同文字的 `Koori_no_Jouheki` 与 `22/7`。
   - 已知限制：括号或花括号内的中文别名并入同一语言槽（如
     `与暗黑召唤师秘密恋爱中 黑暗召唤师在地下恋爱中`），不生成独立别名候选；
     匹配可继续使用日文/英文等其他语言候选。
   - 已识别集数时，独立的 `END` 标记作为元数据消费，不进入标题。
3. 纯 CJK 字幕方括号先按字幕消费，例如 `[繁日双语]`、`[简日双语]`，不进入标题。
4. 按文字系统拆分混合标题：
   - 中文/日文/英文连续 run；
   - `中文名 Dark Summoner to Dekiteiru` → `titleZh` + `titleEn`；
   - 只有两种语言且边界明确时才拆，否则保留完整标题。
5. 同语言片段用空格连接。
6. 标题为空时使用 `fallbackTitle`；仍为空则返回 `null`。

标题候选顺序由 `match` 层决定，parser 不负责选择“官方标题”。

### 6.9 失败语义

- 只有技术标签、没有标题：`null`。
- 只有标题、没有集数：合法结果，`episode=null`、`mediaType=unknown`；由 policy 决定忽略或待审核。
- 规则冲突无法裁决：保留 `mediaType=unknown` / `episode=null`，并写入 `evidence`；
  不能猜一个集数。

## 7. 冲突与优先级

第一阶段采用“有序规则 + span mask + 字段优先级”，不立即实现完整的
candidate/resolver/trace 框架。必须满足：

- 单值字段只接受一个赢家。
- 原子 claim 不拆分：`S02E05`、`OVA01`、`01-12` 不能变成互相矛盾的半份结果。
- 相同优先级冲突时不静默覆盖，保留 `unknown` / `null` 并记录 evidence。
- 电影标记优先于尾部裸数字。
- 范围/合集标记优先于尾部裸数字。
- 年份规则优先于裸数字，但低于明确集数标记。
- 分辨率规则先于年份规则消费 `1920x1080`。

如果第一阶段后仍出现大量顺序依赖，再引入：

```text
Observation → Candidate → Resolver → Decision → ParseTrace
```

完整 candidate/resolver 是 Phase 3 的可选项，不是首版必需。

## 8. 匹配层

新增：

```ts
matchRelease(parsed: ParsedRelease, options: MatchOptions): Promise<MatchedAnime | null>
```

规则：

1. 按 `titleZh`、`titleEn`、`titleJa` 生成候选；不把完整混合标题当唯一输入。
2. 只有显式分隔符或混合文字边界才生成片段；`Fate/Zero` 保持整体。
3. 每个候选继承 `season` / `mediaType` / `releaseKind`。
4. 候选命中后仍要求季数一致；中文“第二季”不能被英文标题候选绕过。
5. 低置信度、多候选 → `null`；有本地候选但集数不匹配该季范围时，返回
   `episodeMismatch` 标记，调用方转 `NEEDS_REVIEW`，不回退到 Bangumi 导入新条目。
6. 复用 `CatalogImportService.resolveByTitle()` 的别名、本地目录、Bangumi
   搜索与阈值，不重复实现匹配算法。

兼容：

- `resolveByTitle(title, options)` 保留标题参数，并新增可选的
  `season` / `episode` / `episodeOffset` 用于季集匹配。
- `matchRelease()` 内部循环候选并调用它，跳过 mismatch 候选继续尝试其他标题
  槽；全部不匹配时返回第一个 mismatch 供调用方审核。
- 手动磁力与 RSS 共用 `matchRelease()`，消除两条链路的差异；RSS 的
  `RssFeed.episodeOffset` 同时参与季选择和最终集数换算。

### 8.1 绝对集数与季内集数偏移

发布名常用绝对集数（`Koori no Jouheki - 24`），目录则按季保存相对集数
（第二季第 10 话）。新增 `Anime.episodeOffset` 作为每部番的显式映射：

```text
catalogEpisode = releaseEpisode + Anime.episodeOffset
```

规则：

1. `episodeOffset` 默认为 0，只支持 0 或负数；冰之城墙第二季为 `-14`，药屋少女
   第三季为 `-48`，千岁同学第二季为 `-13`。正数映射与“已经是目录集数”的资源有歧义，
   数据库检查约束和审核绑定都会拒绝正数。
2. 同一条目有多个别名时，优先选择“加上自身偏移后落在该季
   `1..totalEpisodes` 内”的条目；未带季标记且多季都落在范围内时按季数升序，
   第一季优先。因此基础标题同时挂在两季时，24 会选第二季，10 会选第一季。
   显式季标记仍然精确过滤，不会被这个默认偏好绕过。
3. 发布名已带目标季标记（如 `S02E01`）时视为相对集数，不应用偏移；未带季
   标记但原始集数已经落在该季范围内时，也按相对集数处理。只有“未标记且超出
   该季范围”的集数才按绝对集数换算，避免重复相减。
4. `RssFeed.episodeOffset` 是单番订阅的显式覆盖；非 0 时优先于
   `Anime.episodeOffset`，两者不相加。匹配季选择和最终集数换算使用同一个
   feed override。
5. 换算后仍超出 `totalEpisodes` 的自动资源进入 `NEEDS_REVIEW`，不创建
   provisional 集；`ensureEpisode` 也不会用越界集数抬高 `airedEpisodes`。
6. 人工在 RSS 待审核条目里绑定“目标番剧 + 目标集数”时，可勾选“记住偏移”；
   服务端会写入 `Anime.episodeOffset = 目标集数 - 源集数`（只接受 0 或负数，
   支持半集小数），并把该标题的中/英/日候选加入目标番剧别名。后续同标题资源
   自动换算。
7. 任务待确认面板可以修改目标番剧和目标集数；目标在季内但缺集时，人工确认会
   创建 provisional 集。超出季范围的确认请求返回 400，避免再次制造死条目。
8. 已知限制：当某季总集数很大、绝对集数与相对集数范围重叠时，缺少季标记的
   资源本质上有歧义；此时保守选择较早季或进入待审核，不靠猜测。没有引入
   TMDB 自动检测或 TheXEM 式外部映射表。

## 9. 准入策略

```ts
type Admission =
  | { action: 'import'; episode: number }
  | { action: 'review'; reason: string }
  | { action: 'ignore'; reason: string }
```

当前产品策略：

| 解析结果                                                | 动作                         |
| ------------------------------------------------------- | ---------------------------- |
| `mediaType=episode` + `releaseKind=single` + 正整数集数 | 自动导入                     |
| `range` / `batch` / `collection`                        | `review`，不自动创建任务     |
| `movie`                                                 | `review`，当前产品不自动入库 |
| `ova` / `oad` / `special`                               | `review`，后续再决定是否支持 |
| `pv` / `opening` / `ending`                             | `ignore`                     |
| `unknown` / `episode=null`                              | `review`                     |

第一阶段不改数据库：

- `RssItem` 继续只存 `parsedTitle/season/episode/group/resolution`。
- `review` 使用现有 `RssItem.state=NEEDS_REVIEW`，把原因写入 `error`。
- `ignore` 的具体状态在实现时确认；不能与“解析失败”混用同一个错误文案。

后续如需要审计，可新增 nullable 字段：

```text
RssItem.mediaType
RssItem.releaseKind
RssItem.episodeEnd
```

这会改变数据形状和 Prisma schema，必须先确认，再单独提交。

## 10. 集成与迁移

当前调用点：

- `server/src/acquisitions/rss.service.ts`：`processFeedItem()` 调用
  `parseRelease()` + `admitRelease()` + `matchReleaseWithFallback()`。
- `server/src/worker/pipeline.service.ts`：手动磁力 fallback 使用同一组函数。
- `server/src/acquisitions/identify.service.ts`：`identify()` 仍使用旧的
  `parseReleaseName()` 做文件名候选搜索；发布名解析主路径已切到结构化解析器。

迁移阶段：

### Phase 1：解析器核心（已完成）

- 新增 `release/` 模块和新的 `ParsedRelease`，与 `identify.service.ts` 中的旧接口并存。
- 旧 `parseReleaseName()` 保持既有返回结构与主要行为，并同步支持复合括号集数
  与共享的中文数字季解析，供 `identify()` 的文件名候选搜索使用。
- `titleVariants()` 已由 `release/match.ts` 的 `releaseTitleCandidates()` 取代。
- 建立 golden corpus、契约测试、属性测试。
- 验收：全量测试通过；新接口能正确分类范围/合集/电影/OVA/PV。

Phase 1 已知限制：

- 规则采用有序 first-match；范围/合集先于 `EP05`/`第05话`，避免 `01-12` 被拆成单集。
- `S01E01-S01E12` 这类 SxE 范围解析器仍只取首集，但准入策略会检测原始 SxE 范围并转待审核，不会自动导入第 1 集。
- `TCSC` 目前可能归为 `CHT`；小写 `op`/`ed` 尚未覆盖。
- `Title - 01 - Episode Name` 现在能识别第 1 集，但集标题仍并入主标题候选，尚未单独拆出。
- 未改数据库 schema。

### Phase 2：RSS 接入（已完成）

- `rss.service` 使用 `parseRelease()` + `admitRelease()` + `matchReleaseWithFallback()`。
- 先对所有标题候选做别名/本地目录匹配，再按 `feed.autoImport` 回退到 Bangumi 搜索/导入。
- RssItem 仍写旧字段；`parsedTitle` 存首选语言标题，分类只用于策略和错误文案。
- 非单集资源进入 `NEEDS_REVIEW`，错误文案说明范围/合集/电影/OVA/PV 等原因。
- `acquisitions.service.spec.ts` 覆盖星号格式、范围、Fate/Zero、未匹配和已建任务场景。

### Phase 3：手动磁力接入（已完成）

- `pipeline.service` 的 fallback 复用 `parseRelease()` + `admitRelease()` + `matchReleaseWithFallback()`。
- 同一发布名在 RSS 和手动磁力下使用相同的标题候选顺序与准入策略。

### Phase 4：可选能力

- `ParseTrace` + 管理页预览。
- 引擎开关（`legacy` / `structured`）用于回退。
- RssItem 分类字段迁移。
- Mikan 条目主页解析作为匹配失败时的 fallback。

每个 Phase 单独 commit，单独过 review；不把解析器重写和调用方迁移塞进同一个提交。

## 11. 测试与正确性

### 11.1 Golden corpus

位置：

```text
server/src/acquisitions/release/__fixtures__/release-title-golden.json
```

首批 40 条，现已扩充到 45 条，后续继续扩展到 50–100 条；来源：

- 现有 `RssItem` 的真实标题；
- 种子数据与 mock fixtures；
- 已修复的线上问题；
- 手工补充的边界格式。

每条包含：

```json
{
  "id": "mikan-liuwei-09",
  "category": "episode",
  "raw": "六四位元字幕组★与暗黑召唤师秘密恋爱中 Dark Summoner to Dekiteiru★09★1920x1080★AVC AAC MP4★繁体中文",
  "expected": {
    "titleEn": "Dark Summoner to Dekiteiru",
    "titleZh": "与暗黑召唤师秘密恋爱中",
    "titleJa": null,
    "group": "六四位元字幕组",
    "season": null,
    "episode": 9,
    "episodeEnd": null,
    "mediaType": "episode",
    "releaseKind": "single",
    "resolution": "1080p",
    "year": null
  }
}
```

测试要求：

- 对公开字段做 `toStrictEqual` 级别的整对象比较。
- 所有字段都要出现；`null`、空数组、枚举值也精确比较。
- 不把 `evidence` / `trace` 放进快照。
- 校验 corpus：id 唯一、raw 唯一、category 非空；后续增加 schema 版本字段。

### 11.2 契约测试

至少覆盖：

- `S02E05`、`Season 2 - 01`、`第2季 第03话`、`第三季`；
- `12.5`、`12v2`、`[12(60)]`；
- `01-12`、`全12话`、`Complete Batch`；
- `剧场版`、`OVA01`、`OAD02`、`SP03`、`PV2`、`NCOP`、`NCED`；
- `Fate/Zero`、`Ranma 1/2`、`86`、`22/7`；
- `1920x1080`、`1920 x 1080`、`1920×1080`；
- `[Movie-Fan] Anime - 01`；
- `The Movie Star Next Door - 03`；
- 只有技术标签、只有标题、空字符串；
- `★` 分隔格式与混合中英标题。

### 11.3 属性 / 变形 / 模糊测试

不新增依赖，使用固定种子的轻量生成器：

- 对同一标题增加/删除/重排技术标签，核心身份不变；
- 等价括号样式（`[]` / `【】` / `()`）语义不变；
- 加字幕组包裹不改变媒体类型和集数；
- 随机输入必须确定、不抛异常；
- `episodeEnd` 存在时 `episode` 必须存在；
- 枚举值、数字、数组类型始终合法。

生成用例总量控制在 300–500 条，固定种子，失败可复现。

### 11.4 Issue 回归

每个解析 bug 对应一个永久 case：

- `liuwei-star-09`：`★` 分隔格式；
- `fate-zero-title`：裸斜杠不能被拆；
- `resolution-year-1920x1080`：分辨率不能当年份；
- `atlas-bracket-title`：`[组][标题][04_集标题]`；
- `numeric-prefix-title`：`29 岁单身中坚冒险家 - 07`；
- `compound-episode-season-note-12-60`：`[12(60)]` 取 12，
  `（第三季后半2027年4月）` 为季/放送注释，混合中英文裸 `/` 拆分；
- `dash-episode-alias-braces-11` / `dash-episode-end-alias-braces-12`：
  短横线集数位于标签/花括号别名之前，`[简／繁]` 归一为 `简繁` 字幕，
  `TV版&完全无修版` / `完全无修版` 是版本标签而非字幕组；
- `seasonal-prefix-made-in-abyss-01` / `seasonal-prefix-preview-made-in-abyss-01`：
  `★07月新番` 记入 tags 并从标题剥离，`[先行版]` 作为版本元数据不进入标题。

### 11.5 集成测试

`acquisitions.service.spec.ts` 的 RssService 测试用 mock Prisma / catalog 验证：

- 星号标题 → 解析 → 中文候选失败 → 英文别名匹配 → 创建任务；
- 范围/合集 → 不创建任务，进入待审核；
- `Fate/Zero` → 只尝试完整标题，不绑定 `Fate`；
- 标题候选顺序为中文 → 英文 → 日文，本地优先，Bangumi 回退；
- 匹配失败 → `NEEDS_REVIEW`，不抛异常。

### 11.6 验收命令

```sh
cd server
npm run typecheck
npm test
npm run build
```

验收标准：

- 现有测试全部通过。
- golden corpus 全部通过。
- 旧 `parseReleaseName()` 在迁移语料上的字段输出与迁移前一致（复合括号集数、
  中文数字季标记除外）。
- 新解析器能正确分类单集/范围/合集/电影/OVA/SP/PV。
- 不新增生产依赖。
- 不改数据库 schema（Phase 1–3）。

## 12. 观测与运维

- 解析失败只记录标题摘要和原因，不记录完整磁力链接或 token。
- 可选 `ParseTrace` 只在测试、调试或管理页预览中启用。
- 不在日志中输出完整 RSS URL（可能含个人 token）。
- 解析器性能不是当前瓶颈；每 15 分钟最多处理数百条标题。Phase 1 不设性能验收阈值，后续如需可单独增加 benchmark，不作为 CI 的机器相关门槛。

## 13. 风险与权衡

| 风险                  | 处理                                          |
| --------------------- | --------------------------------------------- |
| 解析器变复杂          | 先做 span + 规则 MVP，candidate/resolver 后置 |
| 分组误判              | 保守识别；不确定时 `group=null`               |
| 语言拆分误判          | 只在明确边界拆分；候选匹配失败转人工          |
| 范围/合集被误导入     | policy 只允许单集；范围/合集强制 review       |
| 数据库迁移风险        | Phase 1–3 不改 schema                         |
| 两条链路行为不一致    | 统一走 `matchRelease()` / `admitRelease()`    |
| 规则回归              | golden corpus + 属性测试 + issue case         |
| 过度借鉴 Auto_Bangumi | 只借结构，不引入其完整 tokenizer/LLM/TMDB     |

## 14. 提交拆分

```text
1. docs(parser): add release parser architecture                         # 已完成
2. feat(parser): add structured parser, golden corpus, property tests    # 已完成
3. feat(parser): wire structured parser into RSS and manual acquisition  # 已完成
4. feat(parser): add optional trace and admin preview                    # 可选，未做
```

每个提交单独跑 `typecheck` / `test` / `build`，并单独过 commit review。

## 15. 已实现与剩余可选项

已实现的默认决定：

1. 范围/合集/剧场版/OVA/SP 进入 `NEEDS_REVIEW`；PV/OP/ED 由 policy 标记为忽略，
   但当前仍复用 `NEEDS_REVIEW` 状态并写明原因，未新增 ignored 状态。
2. `RssItem` 仍只存 `parsedTitle/season/episode/group/resolution`，未增加分类字段。
3. 未增加 `legacy`/`structured` 运行时引擎开关。
4. 未增加管理员解析预览接口。
5. golden corpus 已扩充到 45 条，后续可继续从 `RssItem` 和日志扩充。

Phase 4 的 `ParseTrace`、管理页预览、分类字段迁移、引擎开关和 Mikan 主页 fallback 仍未实现；
Phase 1–3 不改数据库 schema。
