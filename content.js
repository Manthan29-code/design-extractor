// ============================================================
// content.js — Design Extractor
// Runs on the active page ONLY when triggered by popup.js
// via chrome.scripting.executeScript (NOT on page load)
// ============================================================

// ─────────────────────────────────────────────
// UTILITY: Get unique values from array
// ─────────────────────────────────────────────
function unique(arr) {
  return [...new Set(arr.filter(Boolean))];
}

// ─────────────────────────────────────────────
// UTILITY: Normalize color to hex (skip transparent/none)
// ─────────────────────────────────────────────
function normalizeColor(color) {
  if (!color || color === 'transparent' || color === 'rgba(0, 0, 0, 0)' || color === 'none') return null;
  return color;
}

// ─────────────────────────────────────────────
// 1. COLOR EXTRACTION
// ─────────────────────────────────────────────
function extractColors() {
  const bgColors = new Set();
  const textColors = new Set();
  const borderColors = new Set();
  const accentColors = new Set();
  const gradients = new Set();

  const elements = document.querySelectorAll('*');

  elements.forEach(el => {
    const style = getComputedStyle(el);

    // Background colors
    const bg = normalizeColor(style.backgroundColor);
    if (bg) bgColors.add(bg);

    // Text colors
    const color = normalizeColor(style.color);
    if (color) textColors.add(color);

    // Border colors
    const border = normalizeColor(style.borderColor);
    if (border) borderColors.add(border);

    // Gradients from background-image
    const bgImage = style.backgroundImage;
    if (bgImage && bgImage.includes('gradient')) {
      gradients.add(bgImage);
    }

    // Accent colors from buttons and links
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' || tag === 'button') {
      const c = normalizeColor(style.color);
      if (c) accentColors.add(c);
      const bg2 = normalizeColor(style.backgroundColor);
      if (bg2) accentColors.add(bg2);
    }
  });

  return {
    background: unique([...bgColors]).slice(0, 10),
    text: unique([...textColors]).slice(0, 10),
    border: unique([...borderColors]).slice(0, 8),
    accent: unique([...accentColors]).slice(0, 8),
    gradients: unique([...gradients]).slice(0, 5)
  };
}

// ─────────────────────────────────────────────
// 2. TYPOGRAPHY EXTRACTION
// ─────────────────────────────────────────────
function extractTypography() {
  const fonts = new Set();
  const headingSizes = {};
  const fontWeights = new Set();
  const lineHeights = new Set();
  const letterSpacings = new Set();

  // Extract heading sizes h1–h6
  ['h1','h2','h3','h4','h5','h6'].forEach(tag => {
    const el = document.querySelector(tag);
    if (el) {
      const style = getComputedStyle(el);
      headingSizes[tag] = style.fontSize;
      fonts.add(style.fontFamily.split(',')[0].replace(/['"]/g, '').trim());
    }
  });

  // Extract from body and paragraphs
  const bodyEl = document.body;
  const bodyStyle = getComputedStyle(bodyEl);
  fonts.add(bodyStyle.fontFamily.split(',')[0].replace(/['"]/g, '').trim());

  // Scan all elements for font data
  document.querySelectorAll('p, span, div, a, button, li').forEach(el => {
    const style = getComputedStyle(el);
    const font = style.fontFamily.split(',')[0].replace(/['"]/g, '').trim();
    if (font) fonts.add(font);
    if (style.fontWeight) fontWeights.add(style.fontWeight);
    if (style.lineHeight && style.lineHeight !== 'normal') lineHeights.add(style.lineHeight);
    if (style.letterSpacing && style.letterSpacing !== '0px') letterSpacings.add(style.letterSpacing);
  });

  return {
    font_families: unique([...fonts]).slice(0, 5),
    heading_sizes: headingSizes,
    body_font_size: getComputedStyle(document.body).fontSize,
    font_weights: unique([...fontWeights]).slice(0, 6),
    line_heights: unique([...lineHeights]).slice(0, 4),
    letter_spacings: unique([...letterSpacings]).slice(0, 4)
  };
}

// ─────────────────────────────────────────────
// 3. LAYOUT & SPACING EXTRACTION
// ─────────────────────────────────────────────
function extractLayout() {
  const body = document.body;
  const bodyStyle = getComputedStyle(body);

  // Detect max width from main containers
  let maxWidth = 'unknown';
  const containers = document.querySelectorAll('main, .container, .wrapper, [class*="container"], [class*="wrapper"]');
  if (containers.length > 0) {
    const style = getComputedStyle(containers[0]);
    maxWidth = style.maxWidth !== 'none' ? style.maxWidth : containers[0].offsetWidth + 'px';
  }

  // Detect layout types
  let usesGrid = false;
  let usesFlex = false;
  let gridColumns = 0;

  document.querySelectorAll('*').forEach(el => {
    const style = getComputedStyle(el);
    if (style.display === 'grid') {
      usesGrid = true;
      const cols = style.gridTemplateColumns.split(' ').length;
      if (cols > gridColumns) gridColumns = cols;
    }
    if (style.display === 'flex') usesFlex = true;
  });

  // Section padding pattern
  const sections = document.querySelectorAll('section, [class*="section"]');
  const sectionPaddings = [];
  sections.forEach(s => {
    const style = getComputedStyle(s);
    sectionPaddings.push(style.padding);
  });

  return {
    max_width: maxWidth,
    uses_flexbox: usesFlex,
    uses_grid: usesGrid,
    grid_max_columns: gridColumns,
    section_padding_samples: unique(sectionPaddings).slice(0, 3),
    page_width: document.documentElement.scrollWidth + 'px',
    page_height: document.documentElement.scrollHeight + 'px'
  };
}

// ─────────────────────────────────────────────
// 4. COMPONENT DETECTION
// ─────────────────────────────────────────────
function extractComponents() {
  const components = {};

  // ── Navbar ──
  const nav = document.querySelector('nav, header, [class*="nav"], [class*="header"]');
  if (nav) {
    const navStyle = getComputedStyle(nav);
    const links = nav.querySelectorAll('a');
    const buttons = nav.querySelectorAll('button, [class*="btn"], [class*="cta"]');
    components.navbar = {
      found: true,
      position: navStyle.position, // sticky, fixed, relative
      links_count: links.length,
      has_cta_button: buttons.length > 0,
      has_logo: !!nav.querySelector('img, svg, [class*="logo"]')
    };
  } else {
    components.navbar = { found: false };
  }

  // ── Hero Section ──
  const hero = document.querySelector('[class*="hero"], section:first-of-type, main > *:first-child');
  if (hero) {
    const heroStyle = getComputedStyle(hero);
    components.hero = {
      found: true,
      has_heading: !!hero.querySelector('h1, h2'),
      has_subtext: !!hero.querySelector('p'),
      has_cta_button: !!hero.querySelector('button, a[class*="btn"], [class*="cta"]'),
      has_image: !!hero.querySelector('img'),
      has_video: !!hero.querySelector('video'),
      text_align: heroStyle.textAlign,
      background_color: normalizeColor(heroStyle.backgroundColor),
      min_height: heroStyle.minHeight
    };
  } else {
    components.hero = { found: false };
  }

  // ── Feature Cards ──
  const cards = document.querySelectorAll('[class*="card"], [class*="feature"], [class*="item"]');
  if (cards.length > 0) {
    const firstCard = cards[0];
    components.cards = {
      found: true,
      count: cards.length,
      has_icon: !!firstCard.querySelector('svg, img, [class*="icon"]'),
      has_title: !!firstCard.querySelector('h2, h3, h4'),
      has_description: !!firstCard.querySelector('p'),
      border_radius: getComputedStyle(firstCard).borderRadius,
      has_shadow: getComputedStyle(firstCard).boxShadow !== 'none'
    };
  } else {
    components.cards = { found: false };
  }

  // ── Buttons ──
  const buttons = document.querySelectorAll('button, [class*="btn"], [class*="cta"], a[class*="button"]');
  if (buttons.length > 0) {
    const buttonStyles = [];
    buttons.forEach(btn => {
      const style = getComputedStyle(btn);
      buttonStyles.push({
        border_radius: style.borderRadius,
        padding: style.padding,
        background: normalizeColor(style.backgroundColor),
        color: normalizeColor(style.color),
        border: style.border,
        font_weight: style.fontWeight
      });
    });
    components.buttons = {
      found: true,
      count: buttons.length,
      styles: unique(buttonStyles.map(b => JSON.stringify(b))).slice(0, 3).map(s => JSON.parse(s))
    };
  } else {
    components.buttons = { found: false };
  }

  // ── Footer ──
  const footer = document.querySelector('footer, [class*="footer"]');
  if (footer) {
    const footerColumns = footer.querySelectorAll('[class*="col"], [class*="column"], ul');
    const socialLinks = footer.querySelectorAll('a[href*="twitter"], a[href*="linkedin"], a[href*="instagram"], a[href*="facebook"], a[href*="github"]');
    components.footer = {
      found: true,
      columns_count: footerColumns.length,
      has_social_links: socialLinks.length > 0,
      social_links_count: socialLinks.length
    };
  } else {
    components.footer = { found: false };
  }

  // ── Pricing Section ──
  const pricing = document.querySelector('[class*="pricing"], [id*="pricing"]');
  if (pricing) {
    const pricingCards = pricing.querySelectorAll('[class*="card"], [class*="plan"], [class*="tier"]');
    components.pricing = {
      found: true,
      plans_count: pricingCards.length,
      has_toggle: !!pricing.querySelector('input[type="checkbox"], [class*="toggle"], [class*="switch"]')
    };
  } else {
    components.pricing = { found: false };
  }

  // ── Testimonials ──
  const testimonials = document.querySelector('[class*="testimonial"], [class*="review"], [class*="quote"]');
  if (testimonials) {
    const items = testimonials.querySelectorAll('[class*="item"], [class*="card"], blockquote');
    components.testimonials = {
      found: true,
      count: items.length,
      has_avatar: !!testimonials.querySelector('img[class*="avatar"], img[class*="photo"]')
    };
  } else {
    components.testimonials = { found: false };
  }

  // ── FAQ Section ──
  const faq = document.querySelector('[class*="faq"], [class*="accordion"], [id*="faq"]');
  if (faq) {
    const faqItems = faq.querySelectorAll('[class*="item"], details, [class*="question"]');
    components.faq = {
      found: true,
      items_count: faqItems.length,
      is_accordion: !!faq.querySelector('details, [class*="accordion"]')
    };
  } else {
    components.faq = { found: false };
  }

  return components;
}

// ─────────────────────────────────────────────
// 5. VISUAL EFFECTS EXTRACTION
// ─────────────────────────────────────────────
function extractVisualEffects() {
  let hasGlassmorphism = false;
  let hasGradients = false;
  let hasShadows = false;
  let hasBlur = false;
  let hasAnimations = false;
  const gradientList = new Set();
  const shadowList = new Set();
  const borderRadiusValues = new Set();
  const animationTypes = new Set();

  document.querySelectorAll('*').forEach(el => {
    const style = getComputedStyle(el);

    // Glassmorphism = backdrop-filter blur + semi-transparent bg
    if (style.backdropFilter && style.backdropFilter.includes('blur')) {
      hasGlassmorphism = true;
      hasBlur = true;
    }

    // Gradients
    if (style.backgroundImage && style.backgroundImage.includes('gradient')) {
      hasGradients = true;
      gradientList.add(style.backgroundImage);
    }

    // Shadows
    if (style.boxShadow && style.boxShadow !== 'none') {
      hasShadows = true;
      shadowList.add(style.boxShadow);
    }

    // Blur filter
    if (style.filter && style.filter.includes('blur')) {
      hasBlur = true;
    }

    // Animations
    if (style.animationName && style.animationName !== 'none') {
      hasAnimations = true;
      animationTypes.add(style.animationName);
    }
    if (style.transition && style.transition !== 'all 0s ease 0s') {
      hasAnimations = true;
    }

    // Border radius collection
    if (style.borderRadius && style.borderRadius !== '0px') {
      borderRadiusValues.add(style.borderRadius);
    }
  });

  // Detect border radius pattern
  const radii = [...borderRadiusValues];
  let borderRadiusPattern = 'sharp';
  if (radii.some(r => r === '50%' || parseInt(r) > 50)) borderRadiusPattern = 'pill / fully rounded';
  else if (radii.some(r => parseInt(r) >= 12)) borderRadiusPattern = 'rounded';
  else if (radii.some(r => parseInt(r) > 0)) borderRadiusPattern = 'slightly rounded';

  // Dark or light theme
  const bodyBg = getComputedStyle(document.body).backgroundColor;
  const isDark = bodyBg.includes('rgb(0') || bodyBg.includes('rgb(1') || bodyBg.includes('rgb(2') || bodyBg.includes('rgb(3');

  return {
    has_glassmorphism: hasGlassmorphism,
    has_gradients: hasGradients,
    gradient_samples: unique([...gradientList]).slice(0, 4),
    has_shadows: hasShadows,
    shadow_samples: unique([...shadowList]).slice(0, 4),
    has_blur: hasBlur,
    has_animations: hasAnimations,
    animation_names: unique([...animationTypes]).slice(0, 6),
    border_radius_pattern: borderRadiusPattern,
    border_radius_samples: unique(radii).slice(0, 5),
    theme: isDark ? 'dark' : 'light'
  };
}

// ─────────────────────────────────────────────
// 6. IMAGES & MEDIA EXTRACTION
// ─────────────────────────────────────────────
function extractMedia() {
  const images = document.querySelectorAll('img');
  const videos = document.querySelectorAll('video');
  const svgs = document.querySelectorAll('svg');
  const lottie = document.querySelectorAll('lottie-player, [class*="lottie"]');

  // Detect icon library
  const links = document.querySelectorAll('link[href]');
  let iconLibrary = 'custom SVG';
  links.forEach(link => {
    const href = link.getAttribute('href') || '';
    if (href.includes('font-awesome')) iconLibrary = 'Font Awesome';
    if (href.includes('heroicons')) iconLibrary = 'Heroicons';
    if (href.includes('lucide')) iconLibrary = 'Lucide';
    if (href.includes('material-icons')) iconLibrary = 'Material Icons';
  });

  // Check for hero image (large image in first section)
  const heroSection = document.querySelector('[class*="hero"], section:first-of-type');
  const hasHeroImage = heroSection ? !!heroSection.querySelector('img') : false;
  const hasHeroBgVideo = heroSection ? !!heroSection.querySelector('video') : false;

  return {
    total_images: images.length,
    total_videos: videos.length,
    total_svgs: svgs.length,
    has_hero_image: hasHeroImage,
    has_background_video: hasHeroBgVideo,
    uses_lottie: lottie.length > 0,
    icon_library: iconLibrary
  };
}

// ─────────────────────────────────────────────
// 7. REAL CONTENT SAMPLES EXTRACTION
// ─────────────────────────────────────────────
function extractContentSamples() {
  const samples = {};

  // Hero heading and subtext
  const h1 = document.querySelector('h1');
  if (h1) samples.hero_heading = h1.innerText.trim().slice(0, 120);

  const heroP = document.querySelector('[class*="hero"] p, section:first-of-type p');
  if (heroP) samples.hero_subtext = heroP.innerText.trim().slice(0, 200);

  // CTA button text
  const cta = document.querySelector('[class*="cta"], [class*="hero"] button, [class*="hero"] a[class*="btn"]');
  if (cta) samples.cta_text = cta.innerText.trim();

  // Navbar links
  const nav = document.querySelector('nav, header');
  if (nav) {
    const navLinks = nav.querySelectorAll('a');
    samples.nav_links = [...navLinks].map(a => a.innerText.trim()).filter(t => t.length > 0 && t.length < 30).slice(0, 8);
  }

  // All section headings
  const headings = document.querySelectorAll('h2, h3');
  samples.section_headings = [...headings].map(h => h.innerText.trim()).filter(t => t.length > 0 && t.length < 80).slice(0, 10);

  // Feature card titles
  const featureTitles = document.querySelectorAll('[class*="feature"] h3, [class*="card"] h3, [class*="feature"] h4');
  samples.feature_titles = [...featureTitles].map(t => t.innerText.trim()).filter(t => t.length > 0).slice(0, 6);

  return samples;
}

// ─────────────────────────────────────────────
// 8. PAGE STRUCTURE EXTRACTION
// ─────────────────────────────────────────────
function extractPageStructure() {
  // Detect all major sections in order
  const sectionSelectors = [
    { name: 'navbar',       sel: 'nav, header' },
    { name: 'hero',         sel: '[class*="hero"], section:first-of-type' },
    { name: 'logo bar',     sel: '[class*="logo-bar"], [class*="clients"], [class*="brands"]' },
    { name: 'features',     sel: '[class*="feature"], [id*="feature"]' },
    { name: 'how it works', sel: '[class*="how"], [id*="how"]' },
    { name: 'pricing',      sel: '[class*="pricing"], [id*="pricing"]' },
    { name: 'testimonials', sel: '[class*="testimonial"], [class*="review"]' },
    { name: 'faq',          sel: '[class*="faq"], [id*="faq"]' },
    { name: 'cta section',  sel: '[class*="cta-section"], [class*="banner"]' },
    { name: 'footer',       sel: 'footer, [class*="footer"]' }
  ];

  const foundSections = [];
  sectionSelectors.forEach(({ name, sel }) => {
    if (document.querySelector(sel)) foundSections.push(name);
  });

  // Detect scroll animations
  const hasScrollAnimations = !!(
    document.querySelector('[class*="aos"], [data-aos], [class*="animate"], [class*="fade-in"], [class*="slide-up"]')
  );

  // Detect sticky nav
  const navEl = document.querySelector('nav, header');
  const hasStickyNav = navEl ? ['sticky', 'fixed'].includes(getComputedStyle(navEl).position) : false;

  // Detect design style
  const effects = extractVisualEffectsSimple();
  let designStyle = 'minimal';
  if (effects.hasGlassmorphism) designStyle = 'glassmorphism';
  else if (effects.hasGradients && effects.hasShadows) designStyle = 'modern';
  else if (!effects.hasGradients && !effects.hasShadows) designStyle = 'minimal / flat';

  return {
    total_sections: foundSections.length,
    section_order: foundSections,
    has_sticky_nav: hasStickyNav,
    has_scroll_animations: hasScrollAnimations,
    design_style: designStyle
  };
}

// Simple version to avoid double computation
function extractVisualEffectsSimple() {
  let hasGlassmorphism = false, hasGradients = false, hasShadows = false;
  document.querySelectorAll('*').forEach(el => {
    const s = getComputedStyle(el);
    if (s.backdropFilter && s.backdropFilter.includes('blur')) hasGlassmorphism = true;
    if (s.backgroundImage && s.backgroundImage.includes('gradient')) hasGradients = true;
    if (s.boxShadow && s.boxShadow !== 'none') hasShadows = true;
  });
  return { hasGlassmorphism, hasGradients, hasShadows };
}

// ─────────────────────────────────────────────
// MASTER EXTRACTION FUNCTION
// ─────────────────────────────────────────────
function extractDesignData() {
  return {
    // Metadata — OUR namespace only
    meta: {
      url: window.location.href,
      page_title: document.title,
      timestamp: new Date().toISOString(),
      extraction_version: "1.0",
      extractor: "design-extractor-extension"
    },
    colors: extractColors(),
    typography: extractTypography(),
    layout: extractLayout(),
    components: extractComponents(),
    visual_effects: extractVisualEffects(),
    media: extractMedia(),
    content_samples: extractContentSamples(),
    page_structure: extractPageStructure()
  };
}

// ─────────────────────────────────────────────
// LISTEN for message from popup.js
// Only runs when popup says "EXTRACT" — not on page load
// ─────────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'DESIGN_EXTRACTOR_START') {
    try {
      const data = extractDesignData();
      sendResponse({ success: true, data });
    } catch (err) {
      sendResponse({ success: false, error: err.message });
    }
  }
  // Required to keep message channel open for async
  return true;
});
