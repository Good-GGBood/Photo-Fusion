"""Check the desktop theme rail in Chromium after building src-vite.

Uses Python Playwright and PHOTO_FUSION_TEST_BROWSER or its bundled Chromium.
Mounts the Vue templates and built CSS with test icons, without a native library.
"""

import os
from pathlib import Path
import re

from playwright.sync_api import sync_playwright


VITE = Path(__file__).resolve().parents[1] / "src-vite"
SIZES = [(800, 600), (1024, 680), (1280, 720), (1280, 754), (1728, 1122)]


def luminance(color):
    channels = [int(n) / 255 for n in re.findall(r"\d+", color)[:3]]
    assert len(channels) == 3 and color.startswith("rgb("), color
    linear = [n / 12.92 if n <= 0.04045 else ((n + 0.055) / 1.055) ** 2.4 for n in channels]
    return sum(x * y for x, y in zip(linear, (0.2126, 0.7152, 0.0722)))


def mount(page):
    home = (VITE / "src/views/Home.vue").read_text(encoding="utf-8")
    button = (VITE / "src/components/TButton.vue").read_text(encoding="utf-8")
    template = button.split("<template>")[1].split("<Teleport")[0] + "</div>"
    rail_start = home.rindex("<div", 0, home.index("data-pf-rail"))
    rail = home[rail_start:home.index("<!-- Optional update status", rail_start)]
    art = re.search(r"<div [^>]*data-pf-sidebar-art[^>]*></div>", home)[0]
    page.set_content('<div id="app" data-pf-sidebar></div>')
    css, = (VITE / "dist/assets").glob("index-*.css")
    page.add_style_tag(path=str(css))
    page.add_script_tag(path=str(VITE / "node_modules/vue/dist/vue.global.prod.js"))
    page.evaluate("""({template, rail, art}) => {
      const icon = Vue.markRaw({template:'<svg stroke="currentColor"><path d="M1 2h16"/></svg>'})
      const noop = () => {}
      const app = Vue.createApp({
        template: rail + '<div style="height:100vh;margin-left:68px;display:flex;flex-direction:column">' +
          '<div style="flex:1"></div>' + art + '<div id="tray" class="h-10">合集</div></div>',
        data: () => ({
          SIDEBAR:{ALBUM:2,LIBRARY:10,TAG:5,SMART_ALBUM:11},
          config:{main:{sidebarIndex:2},collectionTray:{expanded:false}},
          visibleButtons:Array.from({length:7}, (_,i) => ({index:i+1,icon,text:'item'})),
          databaseCorrupted:false, IconSettings:icon, showDebugBadge:false, libraryMenuItems:[],
          clickSettings:noop,openVault:noop,openDiscovery:noop,openFusion:noop,openUsb:noop
        })
      })
      app.config.globalProperties.$t = key => key
      app.component('ContextMenu',{render:()=>null})
      app.component('TButton',{
        template, props:['icon','buttonSize','text','selected','disabled'],
        setup: () => ({
          handleClick:noop, showTooltip:noop, hideTooltip:noop,
          buttonClasses:'', iconClasses:'', iconStyle:{}
        })
      })
      app.mount('#app')
    }""", dict(template=template, rail=rail.replace("(item as any)", "item"), art=art))


def verify(page, theme, width, height):
    page.set_viewport_size(dict(width=width, height=height))
    result = page.evaluate("""() => {
      const $ = s => document.querySelector(s)
      const rail = $('[data-pf-rail]')
      const selected = $('[data-current]')
      const icon = selected.querySelector('svg')
      const settings = rail.lastElementChild.querySelector('.btn').getBoundingClientRect()
      const art = $('[data-pf-sidebar-art]').getBoundingClientRect()
      return {
        vaultVisible:rail.querySelector('[data-pf-vault]').getBoundingClientRect().height >= 20,
        fg:getComputedStyle(icon).color, bg:getComputedStyle(selected).backgroundColor,
        iconWidth:icon.getBoundingClientRect().width, settingsHeight:settings.height,
        settingsBottom:settings.bottom, railBottom:rail.getBoundingClientRect().bottom,
        overflow:rail.scrollHeight-rail.clientHeight, artHeight:art.height,
        overlap:art.bottom-$('#tray').getBoundingClientRect().top
      }
    }""")
    low, high = sorted(luminance(result[key]) for key in ("fg", "bg"))
    contrast = (high + 0.05) / (low + 0.05)
    context = (theme, width, height, result)
    assert result["vaultVisible"], context
    assert contrast >= 3 and result["iconWidth"] >= 16, context
    assert result["settingsHeight"] >= 30 and result["overflow"] <= 1, context
    assert result["settingsBottom"] <= min(height, result["railBottom"] + 1), context
    assert result["overlap"] <= 0 and (result["artHeight"] > 0) == (height >= 864), context
    return contrast


def main():
    with sync_playwright() as runtime:
        browser = runtime.chromium.launch(executable_path=os.getenv("PHOTO_FUSION_TEST_BROWSER"))
        page = browser.new_page(reduced_motion="reduce")
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        mount(page)
        page.add_style_tag(content="*{ transition:none !important }")
        for theme in ("celadon", "apricot", "tide", "wisteria"):
            page.evaluate("name => document.documentElement.dataset.theme = 'pf-' + name", theme)
            minimum = min(verify(page, theme, *size) for size in SIZES)
            print(f"{theme} passed {len(SIZES)} screen sizes, minimum contrast {minimum:.2f}")
        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    main()
