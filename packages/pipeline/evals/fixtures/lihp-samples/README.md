# Anonymized LIHP Sample Fixtures (`lihp.org/rentals/`)

Captured politely (`>= 1.15s` delay between requests, descriptive `User-Agent: HousingScout/0.1 (+https://github.com/DMcNamara/housing-scout)`) on **2026-12-29** for Stage 1 extractor prompt tuning and M4 synthetic evaluations.

## Access Terms & `robots.txt` Check
Checked `https://www.lihp.org/robots.txt`:
```text
User-agent: *
Disallow: /wp-admin/
Allow: /wp-admin/admin-ajax.php

Sitemap: https://www.lihp.org/wp-sitemap.xml
```
Public `/rentals/` and `/project/<slug>/` pages are allowed.

## Anonymization
- Stripped `<script>`, `<style>`, `<svg>`, and site `<head>` / `<footer>` boilerplate, keeping only `#et-main-area`.
- Replaced email addresses with `owner-contact@example.invalid` and phone numbers with `(555) 010-XXXX`.

## Captured Samples (7 HTTP 200 Pages)
| File | Status | Notes |
| :--- | :--- | :--- |
| `the-belmont-at-eastview.html` | Active | Central Islip (Suffolk) — Studio & 1BR first-come-first-served table with continuation rows |
| `chelsea-commons.html` | Active | Bay Shore (Suffolk) — Studio 80% AMI table with `- \| - \| - \| - \| 2 person` continuation row |
| `15-bond.html` | Closed | Great Neck (Nassau) — 4-story elevator building, 1BR/2BR closed program |
| `avalon-huntington-station.html` | Closed | Huntington Station (Suffolk) — 1BR/2BR/3BR closed program |
| `bryant-plaza.html` | Closed | Roslyn (Nassau) — transit-oriented across from LIRR, closed |
| `cornerstone-hauppauge.html` | Closed | Hauppauge (Suffolk) — **55+ senior** rental housing program, closed |
| `cornerstone-westbury.html` | Closed | Westbury (Nassau) — Studio/1BR/2BR near LIRR, closed |

## Observed HTML Conventions
- Tables use WordPress/Divi `<table>` blocks with columns like `Unit Size | AMI | Monthly Rent | Units Available | Household Size | Annual Income: Minimum - Maximum`.
- Additional household sizes for the same unit/AMI tier appear as **dashed continuation rows** (e.g. `- | - | - | - | 2 person | $69,270 - $105,550`). `htmlToListingText` preserves pipe-delimited rows so Stage 1 inherits unit size, AMI tier, and rent from the parent row.
- Closed program pages remove the rent/income table and display `"The application period is now closed."`.
