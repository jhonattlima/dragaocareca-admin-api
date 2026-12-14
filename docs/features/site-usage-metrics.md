# Site usage metrics

`GET /v1/metrics/site-usage` is authenticated and returns aggregated Umami metrics for the requested `days` range (1–366). The regular response contains daily pageviews and sessions plus range totals for visitors, pageviews, sessions, bounces, and time spent.

The Umami pageview time-series API does not return daily unique-visitor counts. When the Admin UI operator selects **Visitantes estimados**, it requests `visitorsSeries=true`; the API then requests daily `stats` windows from Umami and adds `visitors` to each returned series point. This extra work is opt-in. Each daily visitor count is unique within that day; daily counts are not additive and do not equal the unique-visitor total for the full range.

The Admin UI uses the selected metric to rebuild its chart locally. The SVG pointer marker is rendered in a pixel-sized overlay that matches the plot area, avoiding stretching from the chart's non-uniform SVG viewBox.

The route remains protected by `requireAuth`. API credentials and Umami requests stay server-side.
