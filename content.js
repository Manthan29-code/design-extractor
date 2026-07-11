(() => {
  if (globalThis.__designExtractorInjected) return
  globalThis.__designExtractorInjected = true

  const MAX_SAMPLES = 12
  const useful = value => value && !['none', 'normal', '0px', 'rgba(0, 0, 0, 0)', 'transparent'].includes(value)
  const text = (element, limit = 180) => (element?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, limit)
  const unique = values => [...new Set(values.filter(Boolean))]
  const selectorName = el => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.classList?.length ? `.${[...el.classList].slice(0, 2).join('.')}` : ''}`

  function visibleElements() {
    return [...document.querySelectorAll('body *')].filter(el => {
      const style = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0
    })
  }

  function tally(map, value, area = 1) {
    if (!useful(value)) return
    const item = map.get(value) || { value, count: 0, area: 0 }
    item.count += 1
    item.area += Math.round(area)
    map.set(value, item)
  }

  function ranked(map, limit = MAX_SAMPLES) {
    return [...map.values()].sort((a, b) => b.area - a.area || b.count - a.count).slice(0, limit)
  }

  function colorGroup(map, kind) {
    const roles = {
      background: ['page/background', 'surface', 'surface variant'],
      text: ['body text', 'heading text', 'muted text'],
      border: ['border', 'divider'],
      accent: ['primary accent', 'secondary accent']
    }
    return ranked(map, 8).map((item, i) => ({ ...item, role: roles[kind]?.[i] || kind }))
  }

  function extractTokens(elements, styles) {
    const backgrounds = new Map()
    const texts = new Map()
    const borders = new Map()
    const accents = new Map()
    const fontStyles = new Map()
    const spacing = new Map()
    const radii = new Map()
    const shadows = new Map()
    const gradients = new Map()

    elements.forEach(el => {
      const s = styles.get(el)
      const rect = el.getBoundingClientRect()
      const area = rect.width * rect.height
      const tag = el.tagName.toLowerCase()

      tally(backgrounds, s.backgroundColor, area)
      tally(texts, s.color, area)
      tally(borders, s.borderTopColor, rect.width + rect.height)
      tally(radii, s.borderRadius, area)
      tally(shadows, s.boxShadow, area)

      if (s.backgroundImage?.includes('gradient')) {
        tally(gradients, s.backgroundImage, area)
      }

      if (tag === 'button' || tag === 'a' || el.getAttribute('role') === 'button') {
        tally(accents, s.backgroundColor, area)
        tally(accents, s.color, area)
      }

      if (/^(h[1-6]|p|a|button|label|li)$/.test(tag) && text(el, 1)) {
        tally(fontStyles, `${s.fontFamily.split(',')[0].replace(/["']/g, '').trim()} | ${s.fontSize} | ${s.fontWeight} | ${s.lineHeight} | ${s.letterSpacing}`, area)
      }

      // Semicolon required here to prevent JavaScript from executing the preceding line as a function call with an array index access tool
      ;[s.gap, s.rowGap, s.columnGap, s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft, s.marginTop, s.marginBottom].filter(useful).forEach(value => tally(spacing, value))
    })

    return {
      colors: {
        backgrounds: colorGroup(backgrounds, 'background'),
        text: colorGroup(texts, 'text'),
        borders: colorGroup(borders, 'border'),
        accents: colorGroup(accents, 'accent'),
        gradients: ranked(gradients, 6)
      },
      typography: ranked(fontStyles, 10).map(item => {
        const [font_family, font_size, font_weight, line_height, letter_spacing] = item.value.split(' | ')
        return { font_family, font_size, font_weight, line_height, letter_spacing, usage_count: item.count }
      }),
      spacing_scale: ranked(spacing, 12).map(item => ({ value: item.value, usage_count: item.count })),
      radii: ranked(radii, 8).map(item => ({ value: item.value, usage_count: item.count })),
      shadows: ranked(shadows, 6).map(item => ({ value: item.value, usage_count: item.count }))
    }
  }

  function readCssVariables() {
    const root = getComputedStyle(document.documentElement)
    const variables = []
    for (const name of root) {
      if (name.startsWith('--')) {
        const value = root.getPropertyValue(name).trim()
        if (value) variables.push({ name, value })
      }
    }
    return variables.slice(0, 80)
  }

  function sectionType(el) {
    const hint = `${el.id} ${el.className || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase()
    if (el.matches('header, nav') || /nav|header/.test(hint)) return 'navbar'
    if (/hero|banner|masthead/.test(hint)) return 'hero'
    if (/pricing|plans?/.test(hint)) return 'pricing'
    if (/testimonial|review|quote/.test(hint)) return 'testimonials'
    if (/faq|accordion/.test(hint)) return 'faq'
    if (/feature|benefit|service/.test(hint)) return 'features'
    if (el.matches('footer') || /footer/.test(hint)) return 'footer'
    return el.tagName.toLowerCase() === 'section' ? 'section' : 'content section'
  }

  function componentType(el) {
    const tag = el.tagName.toLowerCase()
    const hint = `${el.className || ''} ${el.id || ''}`.toLowerCase()
    if (tag === 'button' || el.getAttribute('role') === 'button' || /\b(btn|button|cta)\b/.test(hint)) return 'button'
    if (/card|tile/.test(hint)) return 'card'
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return 'form control'
    if (tag === 'img' || tag === 'picture') return 'image'
    return null
  }

  function extractComponentLibrary(elements, styles) {
    const groups = new Map()
    elements.forEach(el => {
      const type = componentType(el)
      if (!type) return
      const s = styles.get(el)
      const signature = [type, s.display, s.padding, s.borderRadius, s.backgroundColor, s.color, s.border, s.boxShadow, s.fontWeight].join('|')
      const item = groups.get(signature) || {
        type,
        count: 0,
        style: {
          display: s.display,
          padding: s.padding,
          border_radius: s.borderRadius,
          background: s.backgroundColor,
          color: s.color,
          border: s.border,
          shadow: s.boxShadow,
          font_weight: s.fontWeight
        },
        examples: []
      }
      item.count += 1
      if (item.examples.length < 3) item.examples.push(text(el, 80) || selectorName(el))
      groups.set(signature, item)
    })
    return [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 30)
  }

  function sectionCandidates() {
    const main = document.querySelector('main')
    const parents = main ? [...main.children] : [...document.body.children]
    return unique([document.querySelector('header, nav'), ...parents, document.querySelector('footer')]).filter(el => {
      const r = el.getBoundingClientRect()
      return r.width > 150 && r.height > 40
    }).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
  }

  function describeSection(el, index, styles) {
    const s = styles.get(el) || getComputedStyle(el)
    const r = el.getBoundingClientRect()
    const headings = [...el.querySelectorAll('h1,h2,h3')].map(item => text(item, 120)).filter(Boolean).slice(0, 3)
    const paragraphs = [...el.querySelectorAll('p')].map(item => text(item, 180)).filter(Boolean).slice(0, 2)
    const calls = [...el.querySelectorAll('button,a')].map(item => text(item, 60)).filter(value => value && value.length < 60).slice(0, 5)
    const counts = {}

      ;[...el.querySelectorAll('button,[class*="card" i],[class*="tile" i],input,textarea,select,img')].forEach(child => {
        const type = componentType(child)
        if (type) counts[type] = (counts[type] || 0) + 1
      })

    return {
      id: `section_${index + 1}`,
      type: sectionType(el),
      selector_hint: selectorName(el),
      bounds: {
        x: Math.round(r.left + scrollX),
        y: Math.round(r.top + scrollY),
        width: Math.round(r.width),
        height: Math.round(r.height)
      },
      layout: {
        display: s.display,
        grid_columns: s.display === 'grid' ? s.gridTemplateColumns : null,
        flex_direction: s.display === 'flex' ? s.flexDirection : null,
        justify_content: s.justifyContent,
        align_items: s.alignItems,
        gap: s.gap,
        padding: s.padding,
        text_align: s.textAlign
      },
      visual_style: {
        background: s.backgroundColor,
        background_image: s.backgroundImage !== 'none' ? s.backgroundImage : null,
        border_radius: s.borderRadius,
        border: s.border,
        shadow: s.boxShadow !== 'none' ? s.boxShadow : null
      },
      content: { headings, paragraphs, calls_to_action: calls },
      components: counts,
      media: {
        images: el.querySelectorAll('img').length,
        videos: el.querySelectorAll('video').length,
        icons: el.querySelectorAll('svg').length
      }
    }
  }

  function extractMedia() {
    return [...document.images].filter(image => image.currentSrc || image.src).slice(0, 30).map(image => ({
      alt: image.alt || null,
      source: image.currentSrc || image.src,
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
      aspect_ratio: image.naturalWidth && image.naturalHeight ? Number((image.naturalWidth / image.naturalHeight).toFixed(2)) : null
    }))
  }

  function extractDesignData() {
    const elements = visibleElements()
    const styles = new Map(elements.map(el => [el, getComputedStyle(el)]))
    const effects = { gradients: 0, shadows: 0, blur: 0, animations: 0 }

    elements.forEach(el => {
      const s = styles.get(el)
      if (s.backgroundImage.includes('gradient')) effects.gradients++
      if (s.boxShadow !== 'none') effects.shadows++
      if (s.backdropFilter !== 'none' || s.filter.includes('blur')) effects.blur++
      if (s.animationName !== 'none' || s.transitionDuration !== '0s') effects.animations++
    })

    return {
      meta: {
        url: location.href,
        page_title: document.title,
        timestamp: new Date().toISOString(),
        extraction_version: '2.0',
        viewport: { width: innerWidth, height: innerHeight, device_pixel_ratio: devicePixelRatio },
        page_size: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }
      },
      summary: {
        visible_elements_scanned: elements.length,
        sections_detected: sectionCandidates().length,
        page_theme_hint: getComputedStyle(document.body).colorScheme || 'not declared',
        design_style_hints: Object.entries(effects).filter(([, count]) => count > 0).map(([name]) => name)
      },
      design_tokens: extractTokens(elements, styles),
      css_variables: readCssVariables(),
      sections: sectionCandidates().map((el, index) => describeSection(el, index, styles)),
      component_library: extractComponentLibrary(elements, styles),
      media: {
        images: extractMedia(),
        videos: document.querySelectorAll('video').length,
        svg_icons: document.querySelectorAll('svg').length
      },
      accessibility: {
        language: document.documentElement.lang || null,
        headings: [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(item => ({ level: item.tagName.toLowerCase(), text: text(item, 120) })).filter(item => item.text).slice(0, 40),
        images_missing_alt: [...document.images].filter(image => !image.alt).length,
        landmarks: [...document.querySelectorAll('header,nav,main,aside,footer')].map(item => item.tagName.toLowerCase())
      },
      extraction_notes: [
        'Only rendered, visible DOM elements are analyzed.',
        'Cross-origin stylesheets and closed shadow DOM cannot be fully inspected.',
        'The recorded viewport is the viewport used for this extraction.'
      ]
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action !== 'DESIGN_EXTRACTOR_START') return
    try {
      sendResponse({ success: true, data: extractDesignData() })
    } catch (error) {
      sendResponse({ success: false, error: error.message })
    }
  })
})()