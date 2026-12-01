# Dishant Modh - Personal Portfolio Website

A modern, futuristic portfolio website showcasing expertise in Site Reliability Engineering, Cloud Infrastructure, and Database Administration.

## 🚀 Features

### SEO & Performance
- ✅ Comprehensive SEO meta tags
- ✅ Open Graph tags for social media sharing
- ✅ Structured data (JSON-LD) for better search visibility
- ✅ Sitemap.xml for search engines
- ✅ Robots.txt configuration
- ✅ Optimized font loading with preconnect

### Social Features
- ✅ Social media sharing buttons (Twitter, LinkedIn, Facebook)
- ✅ Social media links in footer
- ✅ Open Graph images for rich previews

### Design Features
- ✅ Modern glassmorphism design
- ✅ Animated gradient backgrounds
- ✅ Dark/Light theme toggle
- ✅ Fully responsive design
- ✅ Smooth scroll animations
- ✅ Custom favicon

### Analytics Setup (Optional)
To enable Google Analytics:
1. Get your Google Analytics tracking ID (G-XXXXXXXXXX)
2. Open `index.html`
3. Uncomment the Google Analytics section at the bottom
4. Replace `G-XXXXXXXXXX` with your actual tracking ID

## 📁 File Structure

```
├── index.html          # Homepage
├── about.html          # About page
├── experience.html     # Experience page
├── projects.html       # Projects page
├── tools.html / tools.js  # SLO + PostgreSQL config tools
├── 404.html            # Custom not-found page
├── og-image.jpg        # Social share preview (1200x630)
├── resume.html         # Printable web resume (also source for resume.pdf)
├── blog/               # Full article pages (indexable)
├── feed.xml / sitemap.xml / robots.txt / llms.txt
├── failover.js / terminal.js / post.js
├── games.html + word-game / snake-game / typing-game (.html/.js), games-common.js, games-hub.js
├── SEO-GUIDE.md        # Steps to get ranked (Search Console, backlinks)
├── tests/suite.py ... suite4.py  # Browser test suites (Playwright)
├── blog.html           # Blog page
├── contact.html        # Contact page
├── styles.css          # Main stylesheet
├── script.js           # JavaScript functionality
├── sitemap.xml         # SEO sitemap
├── robots.txt          # Search engine directives
├── resume.pdf          # Resume file
└── favicon_io/         # Favicon files
```

## 🔧 Setup Instructions

### 1. Update Personal Information
- Update all meta tags in HTML files with your information
- Replace social media links with your actual profiles
- Update sitemap.xml with your domain

### 2. Add Google Analytics (Optional)
1. Sign up at [Google Analytics](https://analytics.google.com/)
2. Create a property for your website
3. Get your Measurement ID (G-XXXXXXXXXX)
4. Uncomment and update the analytics code in `index.html`

### 3. Add Open Graph Image
- Create an image (1200x630px recommended) named `og-image.jpg`
- Place it in the root directory
- This will be used when your site is shared on social media

### 4. Deploy to GitHub Pages
1. Push your code to a GitHub repository
2. Go to Settings > Pages
3. Select your branch and folder
4. Your site will be live at `https://yourusername.github.io/repository-name`

### 5. Custom Domain (Optional)
- Add your domain to the `CNAME` file
- Configure DNS settings with your domain provider
- Point your domain to GitHub Pages

## 📊 SEO Checklist

- [x] Meta descriptions on all pages
- [x] Open Graph tags
- [x] Twitter Card tags
- [x] Structured data (JSON-LD)
- [x] Sitemap.xml
- [x] Robots.txt
- [x] Canonical URLs
- [x] Alt text for images (add as needed)
- [ ] Google Analytics (optional)
- [ ] Google Search Console verification

## 🎨 Customization

### Colors
Edit CSS variables in `styles.css`:
```css
:root {
  --accent-primary: #3b82f6;
  --accent-secondary: #8b5cf6;
  /* ... */
}
```

### Content
- Update all page content in respective HTML files
- Modify service cards in `index.html`
- Update experience and projects as needed

## 📈 Traffic Generation Tips

1. **Content Marketing**: Regularly update your blog with technical articles
2. **Social Sharing**: Use the social sharing buttons to share your content
3. **SEO**: Keep content fresh and optimize for relevant keywords
4. **Networking**: Share your portfolio on LinkedIn, Twitter, and professional communities
5. **GitHub**: Link to your GitHub profile and showcase projects
6. **Guest Posts**: Write technical articles for other blogs/websites
7. **Community**: Participate in SRE/DevOps communities and forums

## 🔗 Important Links to Update

- LinkedIn profile URL
- GitHub profile URL
- Email address
- Domain name in sitemap.xml and meta tags
- Social media sharing URLs

## 📝 License

This project is open source and available for personal use.

## 🙏 Credits

Built with modern web technologies and best practices for performance and SEO.


## 🧪 Testing

```bash
pip install playwright && playwright install chromium
python3 -m http.server 8000          # terminal 1 (repo root)
python3 tests/suite.py && python3 tests/suite2.py && python3 tests/suite3.py && python3 tests/suite4.py   # terminal 2
```
Covers: console errors, broken links/assets, horizontal overflow on desktop/tablet/mobile,
experience content, command palette (Ctrl/Cmd+K), SLO + PostgreSQL calculators (unit + UI),
contact form success/failure, theme persistence, mobile menu, 404 page.

## ✨ Shortcuts
- `Ctrl/Cmd + K` or `/` opens the command palette.

## New in this version
- `aws-calc.js` + `data/aws-prices-*.json`: AWS Cost Estimator (prices from the AWS Price List API, 7 regions, loaded lazily).
- `tf-plan.js`: Terraform plan analyzer (text and JSON plans).
- `snowflake-calc.js`: Snowflake cost model and SQL generator.
- `career-quiz.html`, `career-data.js`, `career.js`: Career Compass quiz with 10-year roadmaps.
- `blog/it-career-path-guide-for-students-ai-era.html`: career guide article.

### Refreshing AWS prices
The files in `data/` were generated from the public AWS Price List bulk API (no credentials needed):
`https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/<Offer>/current/<region>/index.json`
(offers: AmazonEC2, AmazonRDS, AmazonS3, AWSELB, AWSDataTransfer, AmazonVPC). Re-extract them periodically and update `data/aws-regions.json`.

### Running all tests
```bash
python3 -m http.server 8000                      # terminal 1 (repo root)
python3 tests/suite.py && python3 tests/suite2.py && python3 tests/suite3.py \
  && python3 tests/suite4.py && python3 tests/suite6.py && python3 tests/suite7.py
WIDTHS=320,360,375,390,412 python3 tests/suite5.py   # responsive suite in chunks (it is long)
```
