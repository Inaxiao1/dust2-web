# Third-party notices

The MIT license covers the original source code and documentation contributed to dust2-web. Third-party components and content retain their respective licenses and copyrights.

## Counter-Strike content

Counter-Strike and Dust II names, Valve map geometry, models, textures, animations, sounds, music, finish artwork and game imagery remain subject to the rights of Valve and their respective creators. The same applies to underlying third-party content in screenshots, Blender scenes and exported maps. This is an independent project.

## Libraries, fonts and other assets

Three.js, three-mesh-bvh, ws and Vite provide license notices in their packages. The Kenney and Quaternius CC0 notices apply to their respective assets. Barlow is distributed under the SIL Open Font License 1.1. Its copyright and license are included in `scripts/maps/mode-ui/type/OFL.txt`. Asset-specific sources and notices are listed in `docs/ASSETS.md` in the source tree and `licenses/ASSET-SOURCES.md` in the Windows portable package.

## Android GeckoView test package

The optional Android GeckoView test package includes the unmodified Mozilla GeckoView engine `157.0.20260924084938`. Its covered source is available under the [Mozilla Public License 2.0](https://www.mozilla.org/en-US/MPL/2.0/), with third-party components retaining their accompanying notices. The engine's license notices remain in the packaged Mozilla resources. Corresponding upstream sources are the [Firefox 157.0 source archive](https://archive.mozilla.org/pub/firefox/releases/157.0/source/firefox-157.0.source.tar.xz) and [GeckoView Java sources](https://maven.mozilla.org/maven2/org/mozilla/geckoview/geckoview/157.0.20260924084938/geckoview-157.0.20260924084938-sources.jar).

## Fork additions and upstream attribution

This fork is derived from [ETO-ze/dust2-web](https://github.com/ETO-ze/dust2-web) under the MIT License (`LICENSE.md`). Original source additions in this fork are likewise contributed under the MIT License, while all third-party assets and dependencies retain their own copyrights and licenses:

- **Web client next (`client-next/`)**: SolidJS (`solid-js`) and `vite-plugin-solid` (MIT), TypeScript (Apache-2.0), Three.js and `three-mesh-bvh` (MIT), Vite (MIT).
- **Control plane (`control-plane/`)**: Go standard library (BSD-3-Clause); zero external Go module dependencies.
- **Physics core (`physics-core/`)**: Rust crate contributed under the MIT License.
- **Bilibili Toy SDK**: Dynamically loaded from Bilibili's official host CDN only when executing inside the Bilibili Toy environment; the SDK itself is not redistributed in this repository and remains subject to Bilibili's platform terms.

## 网页发行版与素材来源

《随时随地CS》基于 ETO-ze/dust2-web（online-v1.4.0-perf.6.2，f4a2634）。触控、离线运行及部分人机设计参考 henhaogame/dust2-offline。本项目与 Valve 无隶属关系，未获其官方背书。

- Counter-Strike、Dust II 等名称及相关标识归相应权利人所有。地图、模型、贴图、探员、动作、音效、HUD、原游戏字体及图像等涉及 Valve 和原作者权利。地图导航资料参考 Awpy，背景、图标及雷达图部分经 MurkyYT/cs2-map-icons 获取。
- 外观图案涉及 Valve 和 Steam Workshop 创作者。音乐盒及录音的权利归相应词曲作者、表演者、录音制作者等权利人所有。项目 MIT 许可不涵盖这些内容。来源标注不授予素材再利用权。
- Quaternius 的 Ultimate Modular Men Pack 及 Kenney 的 Impact Sounds 采用 CC0 1.0。Barlow Condensed 字体采用 SIL OFL 1.1。
- 网页端使用 Three.js、three-mesh-bvh 及随 Three.js 提供的 meshoptimizer、fflate、zstddec。zstddec 包含采用 BSD 三条款许可的 Zstandard。ws 用于服务端，Vite 用于构建。
- 发行包中的 NOTICE.txt 随构建生成。随库分发的解码器许可原文来自 https://github.com/zeux/meshoptimizer/blob/v1.1/LICENSE.md 、https://github.com/101arrowz/fflate/blob/v0.8.2/LICENSE 和 https://github.com/donmccurdy/zstddec/blob/main/LICENSE 。
