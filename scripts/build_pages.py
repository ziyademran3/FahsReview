"""Build a static Cloudflare Pages bundle in dist/ from static/."""

from __future__ import annotations

import os
import re
import shutil
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_STATIC_DIR = PROJECT_ROOT / "static"
DEFAULT_OUTPUT_DIR = PROJECT_ROOT / "dist"
DEFAULT_HF_ORIGIN = "https://reviewsignal-ai-fahsreview.hf.space"
DEFAULT_SITE_URL = "https://fahsreview.pages.dev"


def build_pages(
    static_dir: Path = DEFAULT_STATIC_DIR,
    output_dir: Path = DEFAULT_OUTPUT_DIR,
    site_url: str = DEFAULT_SITE_URL,
    api_base_url: str = DEFAULT_HF_ORIGIN,
    source_origin: str = DEFAULT_HF_ORIGIN,
) -> Path:
    """Create a Cloudflare Pages static bundle without Hugging Face canonical headers."""
    clean_site_url = site_url.strip().rstrip("/")
    clean_api_url = api_base_url.strip().rstrip("/")
    clean_source_origin = source_origin.strip().rstrip("/")

    if not clean_site_url.startswith(("http://", "https://")):
        raise ValueError(f"SITE_URL must start with http:// or https://, got: {site_url!r}")
    if clean_api_url and not clean_api_url.startswith(("http://", "https://")):
        raise ValueError(f"API_BASE_URL must start with http:// or https://, got: {api_base_url!r}")

    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    # Copy all static assets under /static/... to preserve existing asset paths
    # while excluding HTML pages so they only exist at / and /about.
    shutil.copytree(
        static_dir,
        output_dir / "static",
        ignore=shutil.ignore_patterns("index.html", "about.html"),
    )

    # Copy favicon to site root for /favicon.ico requests.
    favicon_src = static_dir / "icons" / "favicon.ico"
    if favicon_src.is_file():
        shutil.copy2(favicon_src, output_dir / "favicon.ico")

    # Rewrite and place index.html at / and about.html at /about (clean URL on Pages).
    for html_name in ("index.html", "about.html"):
        html_path = static_dir / html_name
        html = html_path.read_text(encoding="utf-8")
        html = html.replace(clean_source_origin, clean_site_url)
        if html_name == "index.html":
            html = re.sub(
                r'<meta\s+name="api-base-url"\s+content="[^"]*">',
                f'<meta name="api-base-url" content="{clean_api_url}">',
                html,
                count=1,
            )
        (output_dir / html_name).write_text(html, encoding="utf-8")

    # Write robots.txt and sitemap.xml pointing at the Cloudflare Pages domain.
    (output_dir / "robots.txt").write_text(
        f"User-agent: *\nAllow: /\nSitemap: {clean_site_url}/sitemap.xml\n",
        encoding="utf-8",
    )
    (output_dir / "sitemap.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"  <url>\n    <loc>{clean_site_url}/</loc>\n  </url>\n"
        f"  <url>\n    <loc>{clean_site_url}/about</loc>\n  </url>\n"
        "</urlset>\n",
        encoding="utf-8",
    )

    # Cloudflare Pages response headers (clean, no Hugging Face canonical Link header).
    (output_dir / "_headers").write_text(
        "/*\n"
        "  X-Content-Type-Options: nosniff\n"
        "  X-Frame-Options: DENY\n"
        "  Referrer-Policy: strict-origin-when-cross-origin\n"
        "\n"
        "/*.html\n"
        "  Cache-Control: no-cache\n"
        "\n"
        "/\n"
        "  Cache-Control: no-cache\n"
        "\n"
        "/about\n"
        "  Cache-Control: no-cache\n",
        encoding="utf-8",
    )

    return output_dir


def main() -> None:
    site_url = os.environ.get("SITE_URL", DEFAULT_SITE_URL)
    api_base_url = os.environ.get("API_BASE_URL", DEFAULT_HF_ORIGIN)
    out = build_pages(site_url=site_url, api_base_url=api_base_url)
    print(f"Built Cloudflare Pages bundle at {out} (SITE_URL={site_url}, API_BASE_URL={api_base_url})")


if __name__ == "__main__":
    main()
