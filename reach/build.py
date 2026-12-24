#!/usr/bin/env python3
"""
WWJ Reach: nightly build.

Pulls numbers for five channels, saves them, and writes the phone page:
  YouTube    YouTube Analytics API   (OAuth refresh token)
  Facebook   Graph API Page insights (Page token)
  Instagram, TikTok, Pinterest   Buffer API (API key)

Outputs, next to this file:
  history.json  Buffer only keeps 31 days, so every post's running totals are
                saved here each night. This file is the long-term memory.
  data.json     what the page shows
  index.html    template.html with data.json filled in
  posts.json    one record per post for all five platforms (see per_post.py)

If one source fails, last night's numbers for that channel are kept and the
page shows a small "not updated" note. Secrets come from environment
variables (GitHub Actions secrets) and are never printed or written.
Standard library only.
"""

import datetime as dt
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

import per_post  # per-post numbers for every platform -> posts.json

HERE = Path(__file__).resolve().parent
TZ = ZoneInfo("America/Chicago")
PT = ZoneInfo("America/Los_Angeles")  # Facebook cuts its days at Pacific midnight
WEEKS, DAILY = 26, 14
SPAN = WEEKS * 7
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
DOWS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
FB_PAGE_ID_DEFAULT = "1200454029823959"

SECRET_VARS = ["YOUTUBE_REFRESH_TOKEN", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
               "FACEBOOK_PAGE_TOKEN", "BUFFER_API_KEY"]


class SourceError(Exception):
    pass


NOTES = []  # harmless run notes (counts, channel names) saved into data.json


def clean(msg):
    """Strip any secret value out of an error message before it is printed."""
    msg = str(msg)
    for name in SECRET_VARS:
        val = os.environ.get(name)
        if val:
            msg = msg.replace(val, "***")
    return msg[:300]


def need(*names):
    gone = [n for n in names if not os.environ.get(n)]
    if gone:
        raise SourceError("missing secret(s): " + ", ".join(gone))


def http(url, data=None, headers=None, method=None):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        try:
            j = json.loads(body)
        except Exception:
            j = {}
        err = j.get("error")
        if isinstance(err, dict):
            why = err.get("message") or str(err)[:150]
        else:
            why = j.get("error_description") or err or body[:150]
        raise SourceError(f"HTTP {e.code}: {why}")
    except urllib.error.URLError as e:
        raise SourceError(f"network error: {e.reason}")


# ---------------------------------------------------------------- series maths

def iso(d):
    return d.isoformat()


def build_series(daymap, first_date, yday):
    """daymap {date: (views, engaged)} -> (daily 14, weekly 26), ending yesterday.
    Weeks are rolling 7-day blocks ending yesterday, so the newest week is
    exactly the 'last 7 days' on the page. Days before tracking began are None."""
    days = [yday - dt.timedelta(days=i) for i in range(SPAN - 1, -1, -1)]

    def one(d):
        if first_date is None or d < first_date:
            return None
        return daymap.get(d, (0, 0))

    daily = []
    for d in days[-DAILY:]:
        x = one(d)
        daily.append({"d": iso(d), "v": None if x is None else x[0], "e": None if x is None else x[1]})

    weekly = []
    for k in range(WEEKS):
        block = days[k * 7:(k + 1) * 7]
        vals = [one(d) for d in block]
        have = [x for x in vals if x is not None]
        if not have:
            weekly.append({"d": iso(block[0]), "v": None, "e": None})
        else:
            weekly.append({"d": iso(block[0]), "v": sum(x[0] for x in have), "e": sum(x[1] for x in have)})
    return daily, weekly


def entry(key, name, via, views, daymap, first_date, lifetime, yday, through=None):
    """through: last day the numbers cover, when that is earlier than yesterday."""
    daily, weekly = build_series(daymap, first_date, through or yday)
    wv = sum(w["v"] or 0 for w in weekly)
    we = sum(w["e"] or 0 for w in weekly)
    out = {"key": key, "name": name, "via": via, "views": views,
           "since": f"{MONTHS[first_date.month - 1]} {first_date.year}" if first_date else None,
           "daily": daily, "weekly": weekly}
    if through and through != yday:
        out["through"] = iso(through)
    if lifetime is not None:
        # all-time on the page = the 26 weeks shown + this "before" amount
        out["before"] = {"v": max(0, lifetime[0] - wv), "e": max(0, lifetime[1] - we)}
    return out


def empty_entry(key, name, via, views="views"):
    return {"key": key, "name": name, "via": via, "views": views, "since": None,
            "daily": None, "weekly": None}


# --------------------------------------------------------------------- YouTube

def youtube_end(daymap, yday):
    """YouTube reports a day or two late. Return the last day to show, so days it
    has not reported yet are left off instead of drawing as zero-view days."""
    floor = yday - dt.timedelta(days=2)  # only the newest two days can be unreported
    last = max((d for d, (v, e) in daymap.items() if v or e), default=None)
    if last is not None and last >= yday:
        return yday
    return max(last, floor) if last is not None else floor


def content_kind(t):
    """Map YouTube's content-type label to 'shorts' / 'long' / None (ignore).
    Matched loosely (case and punctuation do not matter) because the exact labels
    are not guaranteed: SHORTS -> shorts; STORY -> ignored; anything else
    (regular uploads, live streams) -> long-form."""
    norm = re.sub(r"[^A-Z]", "", str(t).upper())
    if "SHORT" in norm:
        return "shorts"
    if "STORY" in norm:
        return None
    return "long"


def split_daymaps(rows, heads=None):
    """Rows of day, contentType, views, likes, comments, shares ->
    ({"shorts": {date: (views, engaged)}, "long": {...}}, set of type labels seen).
    heads = the API's column names; when given, columns are found by name."""
    names = ["day", "creatorContentType", "views", "likes", "comments", "shares"]
    pos = {n: i for i, n in enumerate(names)}
    if heads and all(n in heads for n in names):
        pos = {n: heads.index(n) for n in names}
    out, seen = {"shorts": {}, "long": {}}, set()
    for r in rows:
        seen.add(str(r[pos["creatorContentType"]]))
        kind = content_kind(r[pos["creatorContentType"]])
        if kind is None:
            continue
        d = dt.date.fromisoformat(r[pos["day"]])
        v = int(r[pos["views"]])
        e = int(r[pos["likes"]]) + int(r[pos["comments"]]) + int(r[pos["shares"]])
        a, b = out[kind].get(d, (0, 0))
        out[kind][d] = (a + v, b + e)
    return out, seen


def youtube_split(rows, first, end, heads=None):
    """Shorts vs long-form daily (14) and weekly (26) series, same shape as the main ones."""
    maps, seen = split_daymaps(rows, heads)
    split = {}
    for kind, dm in maps.items():
        daily, weekly = build_series(dm, first, end)
        split[kind] = {"daily": daily, "weekly": weekly}
    return split, maps, seen


def youtube_auth():
    need("YOUTUBE_REFRESH_TOKEN", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET")
    tok = http("https://oauth2.googleapis.com/token", method="POST",
               data=urllib.parse.urlencode({
                   "client_id": os.environ["GOOGLE_CLIENT_ID"],
                   "client_secret": os.environ["GOOGLE_CLIENT_SECRET"],
                   "refresh_token": os.environ["YOUTUBE_REFRESH_TOKEN"],
                   "grant_type": "refresh_token"}).encode())
    return {"Authorization": "Bearer " + tok["access_token"]}


def fetch_youtube(yday):
    auth = youtube_auth()

    def report(start, dims=None, raw=False):
        q = {"ids": "channel==MINE", "startDate": iso(start), "endDate": iso(yday),
             "metrics": "views,likes,comments,shares"}
        if dims:
            q["dimensions"] = dims
            q["sort"] = dims
        j = http("https://youtubeanalytics.googleapis.com/v2/reports?" + urllib.parse.urlencode(q),
                 headers=auth)
        return j if raw else (j.get("rows") or [])

    daymap, first = {}, None
    for r in report(dt.date(2024, 1, 1), "day"):
        d = dt.date.fromisoformat(r[0])
        v, e = int(r[1]), int(r[2]) + int(r[3]) + int(r[4])
        daymap[d] = (v, e)
        if first is None and (v or e):
            first = d
    life = report(dt.date(2015, 1, 1))
    lifetime = (int(life[0][0]), int(life[0][1]) + int(life[0][2]) + int(life[0][3])) if life else (0, 0)
    end = youtube_end(daymap, yday)
    out = entry("yt", "YouTube", "YouTube API", "views", daymap, first, lifetime, yday, through=end)

    # Shorts vs long-form. A second query; if it fails the page simply shows no split.
    if first is not None:
        try:
            resp = report(first, "day,creatorContentType", raw=True)
            rows = resp.get("rows") or []
            heads = [h.get("name") for h in resp.get("columnHeaders") or []]
            split, maps, seen = youtube_split(rows, first, end, heads)
            s = sum(v for v, _ in maps["shorts"].values())
            lf = sum(v for v, _ in maps["long"].values())
            tot = sum(v for d, (v, _) in daymap.items() if d >= first)
            NOTES.append(f"YouTube split since {iso(first)}: shorts {s} + long-form {lf} of {tot} total views; "
                         f"{len(rows)} rows, content types seen: {sorted(seen) or 'none'}, columns: {heads or 'none'}")
            if s + lf:  # only show the block when the API actually returned numbers
                out["split"] = split
        except Exception as ex:
            msg = clean(ex)
            print(f"::warning::YouTube shorts/long-form split not available: {msg}")
            NOTES.append(f"YouTube split not available: {msg}")
    return out


# -------------------------------------------------------------------- Facebook

def fetch_facebook(yday):
    need("FACEBOOK_PAGE_TOKEN")
    token = os.environ["FACEBOOK_PAGE_TOKEN"]
    page = os.environ.get("FACEBOOK_PAGE_ID") or FB_PAGE_ID_DEFAULT
    end0 = int(dt.datetime.combine(yday + dt.timedelta(days=1), dt.time.min, tzinfo=PT).timestamp())

    def series(metric):
        out = {}
        for i in range(8):  # 92-day chunks, newest first, stop once old chunks are empty
            until = end0 - i * 92 * 86400
            q = {"metric": metric, "period": "day", "since": until - 92 * 86400,
                 "until": until, "access_token": token}
            try:
                data = http(f"https://graph.facebook.com/{page}/insights?" + urllib.parse.urlencode(q))
            except SourceError:
                if i == 0:
                    raise
                break
            vals = (data.get("data") or [{}])[0].get("values") or []
            got = False
            for x in vals:
                t = dt.datetime.strptime(x["end_time"], "%Y-%m-%dT%H:%M:%S%z") - dt.timedelta(seconds=1)
                d = t.astimezone(PT).date()
                n = int(x.get("value") or 0)
                if n:
                    got = True
                out[d] = n
            if i >= 2 and not got:
                break
        return out

    views, eng = series("page_media_view"), series("page_post_engagements")
    daymap = {d: (views.get(d, 0), eng.get(d, 0)) for d in set(views) | set(eng) if d <= yday}
    first = min((d for d, x in daymap.items() if x[0] or x[1]), default=None)
    lifetime = (sum(x[0] for x in daymap.values()), sum(x[1] for x in daymap.values()))
    return entry("fb", "Facebook", "Facebook API", "views", daymap, first, lifetime, yday)


# ------------------------------------------- Facebook posts (what went out, how each did)

FB_LONG_SECONDS = 90  # Facebook treats videos over 90 seconds as regular videos, not Reels
FB_POST_DAYS = 21
FB_MAX_LOOKUPS = 80   # newest posts that get a per-post views lookup
# Meta renames and retires video metrics often, so several are tried; the first that
# works is used for the rest of the run and its name is saved with the results.
FB_VIEW_METRICS = [("video_insights", "total_video_views"), ("video_insights", "fb_reels_total_plays"),
                   ("video_insights", "blue_reels_play_count"), ("video_insights", "post_video_views"),
                   ("insights", "post_media_view"), ("insights", "post_impressions_unique")]


# Tried first: adds like and comment counts per post. If Meta rejects it, the
# existing field sets below are used and those counts are simply missing.
FB_RICH = "id,created_time,length,likes.limit(0).summary(true),comments.limit(0).summary(true),"


def fb_count(r, edge):
    try:
        return int(((r.get(edge) or {}).get("summary") or {}).get("total_count"))
    except (TypeError, ValueError):
        return None


def fb_time(s):
    try:
        return dt.datetime.strptime(s, "%Y-%m-%dT%H:%M:%S%z")
    except Exception:
        return None


def fb_edge(edge, page, token, cutoff, fields_list):
    """Newest-first rows of a Page edge ('videos' or 'video_reels') back to cutoff.
    fields_list = field sets to try in order (a retired field must not sink the call)."""
    last = None
    for fields in fields_list:
        try:
            q = urllib.parse.urlencode({"fields": fields, "limit": 50, "access_token": token})
            data = http(f"https://graph.facebook.com/{page}/{edge}?{q}")
        except SourceError as ex:
            last = ex
            continue
        rows = []
        for _ in range(6):
            got = data.get("data") or []
            rows.extend(got)
            oldest = fb_time(got[-1].get("created_time")) if got else None
            nxt = (data.get("paging") or {}).get("next")
            if not got or (oldest and oldest < cutoff) or not nxt:
                break
            data = http(nxt)
        return rows
    raise last


def fb_views(vid, metric, token):
    kind, name = metric
    q = urllib.parse.urlencode({"metric": name, "access_token": token})
    d = http(f"https://graph.facebook.com/{vid}/{kind}?{q}")
    vals = ((d.get("data") or [{}])[0].get("values")) or []
    v = vals[-1].get("value") if vals else None
    if isinstance(v, dict):
        v = sum(x for x in v.values() if isinstance(x, (int, float)))
    return int(v) if isinstance(v, (int, float)) else None


def fb_live_time(r):
    """When a video really went (or goes) live: publishing_phase.publish_time, else the scheduled time."""
    try:
        pt = ((r.get("status") or {}).get("publishing_phase") or {}).get("publish_time")
        if pt:
            return dt.datetime.strptime(pt, "%Y-%m-%dT%H:%M:%S%z")
    except Exception:
        pass
    sp = r.get("scheduled_publish_time")
    try:
        return dt.datetime.fromtimestamp(int(sp), dt.timezone.utc) if sp else None
    except Exception:
        return None


def fetch_facebook_posts(now):
    """List the Page's recent videos and Reels with length and views, and save them to
    fb_posts.json so a reach drop can be traced to what was actually posted."""
    need("FACEBOOK_PAGE_TOKEN")
    token = os.environ["FACEBOOK_PAGE_TOKEN"]
    page = os.environ.get("FACEBOOK_PAGE_ID") or FB_PAGE_ID_DEFAULT
    cutoff = now - dt.timedelta(days=FB_POST_DAYS)
    errors = []

    items = {}
    for edge, kind, fields in (
            ("video_reels", "reel", [FB_RICH + "description,permalink_url,views,published,scheduled_publish_time,status",
                                     "id,created_time,length,description,permalink_url,views,published,scheduled_publish_time,status",
                                     "id,created_time,length,description,permalink_url,published,scheduled_publish_time,status",
                                     "id,created_time,length,description,permalink_url", "id,created_time,length"]),
            ("videos", "video", [FB_RICH + "title,description,permalink_url,views,published,scheduled_publish_time,status",
                                 "id,created_time,length,title,description,permalink_url,views,published,scheduled_publish_time,status",
                                 "id,created_time,length,title,description,permalink_url,published,scheduled_publish_time,status",
                                 "id,created_time,length,title,description,permalink_url", "id,created_time,length"])):
        try:
            for r in fb_edge(edge, page, token, cutoff, fields):
                t = fb_time(r.get("created_time"))
                if not t or t < cutoff or r["id"] in items:
                    continue  # a reel can also be listed under videos: keep the first (reel) label
                text = " ".join(str(r.get("title") or r.get("description") or "").split())[:60]
                items[r["id"]] = {"id": r["id"], "type": kind, "t": t,
                                  "len": round(float(r["length"])) if r.get("length") is not None else None,
                                  "text": text, "views": r["views"] if isinstance(r.get("views"), int) else None,
                                  # created_time is when the video was uploaded; for a scheduled upload the
                                  # real go-live moment is scheduled_publish_time, so both are kept
                                  "pub": r.get("published"), "sched": r.get("scheduled_publish_time"),
                                  "live": fb_live_time(r) or t,
                                  "status": json.dumps(r.get("status"), separators=(",", ":"))[:240] if r.get("status") is not None else None,
                                  "src": "field:views" if isinstance(r.get("views"), int) else None,
                                  "likes": fb_count(r, "likes"), "comments": fb_count(r, "comments"),
                                  "url": r.get("permalink_url")}
        except Exception as ex:
            errors.append(f"{edge}: {clean(ex)}")

    rows = sorted(items.values(), key=lambda x: x["t"], reverse=True)
    working, misses, tried, probe = {}, {}, 0, {}
    for it in rows[:FB_MAX_LOOKUPS]:
        kind = it["type"]
        if misses.get(kind, 0) >= 3 and kind not in working:
            continue  # nothing has worked for this kind: stop asking
        order = ([working[kind]] if kind in working else []) + [m for m in FB_VIEW_METRICS if m != working.get(kind)]
        got = None
        for m in order:
            try:
                v = fb_views(it["id"], m, token)
            except SourceError as ex:
                probe.setdefault(kind, {}).setdefault(m[1], clean(ex))  # kept only if nothing works for this kind
                continue
            if v is not None:
                got = (m, v)
                break
        tried += 1
        if got:
            working[kind] = got[0]
            it["views"], it["src"] = got[1], got[0][1]
        else:
            misses[kind] = misses.get(kind, 0) + 1

    for kind, msgs in probe.items():
        if kind not in working:  # trial-and-error misses are noise once a metric works
            errors.extend(f"{kind} {name}: {msg}" for name, msg in list(msgs.items())[:3])
    out_items = [{"id": i["id"], "type": i["type"], "at": i["t"].astimezone(TZ).strftime("%Y-%m-%d %H:%M"),
                  "live": i["live"].astimezone(TZ).strftime("%Y-%m-%d %H:%M"),
                  "len": i["len"], "views": i["views"], "src": i["src"], "text": i["text"],
                  "pub": i["pub"], "status": i["status"],
                  "sched": (dt.datetime.fromtimestamp(int(i["sched"]), TZ).strftime("%Y-%m-%d %H:%M")
                            if isinstance(i["sched"], (int, float)) or str(i["sched"]).isdigit() else i["sched"])}
                 for i in rows]
    days = {}
    for i in rows:
        d = i["t"].astimezone(TZ).date()
        r = days.setdefault(d, {"d": iso(d), "short": 0, "long": 0, "short_views": 0, "long_views": 0, "unknown": 0})
        long_ = (i["len"] or 0) > FB_LONG_SECONDS
        r["long" if long_ else "short"] += 1
        if i["views"] is None:
            r["unknown"] += 1
        else:
            r["long_views" if long_ else "short_views"] += i["views"]
    result = {"updated": label(now), "cutoff_days": FB_POST_DAYS, "long_over_seconds": FB_LONG_SECONDS,
              "view_metrics_used": {k: m[1] for k, m in working.items()}, "errors": errors,
              "days": [days[d] for d in sorted(days, reverse=True)], "items": out_items}
    (HERE / "fb_posts.json").write_text(json.dumps(result, indent=1), encoding="utf-8")
    # trimmed copy for the page: newest go-live first
    page_items = sorted(rows, key=lambda x: x["live"], reverse=True)
    result_page = {"long_over": FB_LONG_SECONDS, "days": FB_POST_DAYS,
                   "items": [{"t": i["live"].astimezone(TZ).strftime("%Y-%m-%dT%H:%M"), "len": i["len"],
                              "v": i["views"], "k": i["type"], "x": i["text"][:48],
                              "ty": per_post.post_type(None, i["text"], i["len"])[0],
                              "up": i["live"] > now} for i in page_items]}

    nl = sum(1 for i in rows if (i["len"] or 0) > FB_LONG_SECONDS)
    unpub = sum(1 for i in rows if i["pub"] is False)
    nviews = sum(1 for i in rows if i["views"] is not None)
    NOTES.append(f"Facebook posts, last {FB_POST_DAYS} days: {sum(1 for i in rows if i['type'] == 'reel')} reels, "
                 f"{sum(1 for i in rows if i['type'] == 'video')} other videos, {nl} over {FB_LONG_SECONDS}s; "
                 f"views known for {nviews} of {len(rows)}, not yet published {unpub} (metrics: {result['view_metrics_used'] or 'none'})"
                 + (f"; problems: {'; '.join(errors)[:240]}" if errors else ""))
    return result_page, rows


# ---------------------------------------------------------------------- Buffer

BUFFER_KEYS = {"instagram": ("ig", "Instagram"), "tiktok": ("tt", "TikTok"), "pinterest": ("pin", "Pinterest")}

POSTS_Q = """query($org: OrganizationId!, $after: String, $ch: [ChannelId!]){
  posts(first:100, after:$after, input:{organizationId:$org, filter:{status:[sent], channelIds:$ch},
        sort:[{field:dueAt, direction:desc}]}){
    edges{ node{ id channelService sentAt metrics{ type value } } }
    pageInfo{ hasNextPage endCursor } } }"""


def gql(query, variables=None):
    need("BUFFER_API_KEY")
    r = http("https://api.buffer.com", method="POST",
             data=json.dumps({"query": query, "variables": variables or {}}).encode(),
             headers={"Authorization": "Bearer " + os.environ["BUFFER_API_KEY"],
                      "Content-Type": "application/json"})
    if r.get("errors"):
        raise SourceError("Buffer: " + str(r["errors"][0].get("message"))[:150])
    return r["data"]


def post_numbers(metrics):
    m = {x["type"]: x.get("value") or 0 for x in metrics}
    views = m["views"] if "views" in m else m.get("impressions", 0)
    eng = sum(m.get(k, 0) for k in ("reactions", "comments", "shares", "saves"))
    return int(round(views)), int(round(eng))


def update_history(history, yday):
    orgs = gql("{ account { organizations { id } } }")["account"]["organizations"]
    NOTES.append(f"Buffer: {len(orgs)} organization(s) visible to the API key")
    org = orgs[0]["id"]
    chans = gql("query($o: OrganizationId!){ channels(input:{organizationId:$o}){ id service isLocked isDisconnected } }",
                {"o": org})["channels"]
    if not chans:
        raise SourceError("this Buffer API key can see no channels (key made under a different Buffer login?)")
    locked = {c["service"]: bool(c.get("isLocked")) for c in chans if c["service"] in BUFFER_KEYS}
    ids = [c["id"] for c in chans if c["service"] in BUFFER_KEYS and not c.get("isLocked") and not c.get("isDisconnected")]
    NOTES.append("Buffer channels: " + ", ".join(
        f"{c['service']}{' (locked)' if c.get('isLocked') else ''}{' (disconnected)' if c.get('isDisconnected') else ''}"
        for c in chans) + f"; tracking {len(ids)}")
    asof = iso(yday)
    if ids:
        after, seen, query = None, 0, per_post.POSTS_Q_RICH
        for _ in range(30):
            try:
                page = gql(query, {"org": org, "after": after, "ch": ids})["posts"]
            except SourceError as ex:
                if query is POSTS_Q:
                    raise
                NOTES.append(f"Buffer per-post details not available, plain numbers only: {clean(ex)}")
                query = POSTS_Q
                page = gql(query, {"org": org, "after": after, "ch": ids})["posts"]
            for edge in page["edges"]:
                n = edge["node"]
                seen += 1
                if n["metrics"] is None or n["channelService"] not in BUFFER_KEYS:
                    continue  # no numbers yet: nothing to save, try again tomorrow
                v, e = post_numbers(n["metrics"])
                sent = dt.datetime.fromisoformat(n["sentAt"].replace("Z", "+00:00")).astimezone(TZ).date()
                rec = history["posts"].setdefault(n["id"], {"ch": n["channelService"], "sent": iso(sent), "snaps": []})
                snaps, row = rec["snaps"], [asof, v, e]
                if snaps and snaps[-1][0] == asof:
                    snaps[-1] = row  # same night run twice: replace
                elif not snaps or (snaps[-1][1], snaps[-1][2]) != (v, e):
                    snaps.append(row)
                rec["seen"] = asof
                per_post.buffer_details(rec, n, TZ)
            if not page["pageInfo"]["hasNextPage"]:
                break
            after = page["pageInfo"]["endCursor"]
        NOTES.append(f"Buffer posts read: {seen}; saved with numbers: {len(history['posts'])}")
    return locked


def history_daymap(history, channel):
    """Turn saved running totals into per-day numbers.
    A post's first saved total lands on the day it was sent; every later change
    lands on the night it was seen."""
    dm = {}

    def add(d, v, e):
        a, b = dm.get(d, (0, 0))
        dm[d] = (a + v, b + e)

    for rec in history["posts"].values():
        if rec["ch"] != channel or not rec["snaps"]:
            continue
        snaps = rec["snaps"]
        first_seen = dt.date.fromisoformat(snaps[0][0])
        add(min(dt.date.fromisoformat(rec["sent"]), first_seen), snaps[0][1], snaps[0][2])
        for prev, cur in zip(snaps, snaps[1:]):
            add(dt.date.fromisoformat(cur[0]), cur[1] - prev[1], cur[2] - prev[2])
    return {d: (max(0, v), max(0, e)) for d, (v, e) in dm.items()}


def buffer_entries(history, locked, yday):
    out = {}
    for service, (key, name) in BUFFER_KEYS.items():
        via = "Buffer" + (" · locked on the free plan" if locked.get(service) else "")
        dm = history_daymap(history, service)
        if not dm:
            out[key] = empty_entry(key, name, via)
            continue
        first = min(dm)
        lifetime = (sum(x[0] for x in dm.values()), sum(x[1] for x in dm.values()))
        out[key] = entry(key, name, via, "views", dm, first, lifetime, yday)
    return out


# ------------------------------------------------------------------------ main

def load(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def build_yt_page_list(path, now, days=21):
    """Trimmed list of recent YouTube videos for the page, newest first."""
    posts = json.loads(path.read_text(encoding="utf-8")).get("posts", [])
    cut = (now.date() - dt.timedelta(days=days)).isoformat()
    items = []
    for x in posts:
        if x.get("p") != "yt" or not x.get("t") or x["t"][:10] < cut:
            continue
        items.append({"t": x["t"][:16], "len": x.get("len"), "v": x.get("v"),
                      "k": "short" if "/shorts/" in (x.get("url") or "") else "video",
                      "x": (x.get("x") or "")[:60], "wp": x.get("watch_pct"), "ty": x.get("type"), "up": False})
    items.sort(key=lambda i: i["t"], reverse=True)
    return {"days": days, "items": items} if items else None


def build_type_table(path, events, now, min_age=3):
    """Median views per post type, per platform, split into periods at each date the posting method
    changed for that platform. Posts younger than min_age days are left out (numbers still growing)."""
    posts = json.loads(path.read_text(encoding="utf-8")).get("posts", [])
    out = {}
    for plat in ("yt", "fb", "ig", "tt"):
        cuts = []
        for c in sorted({e["date"] for e in events
                         if plat in (e.get("platforms") or []) and e.get("split", True)}):
            # changes within 2 days of each other count as one (a one-day period tells us nothing)
            if not cuts or (dt.date.fromisoformat(c) - dt.date.fromisoformat(cuts[-1])).days >= 3:
                cuts.append(c)
        starts = [None] + cuts  # period i runs from starts[i] up to (not including) starts[i+1]
        periods = []
        for i, st in enumerate(starts):
            en = starts[i + 1] if i + 1 < len(starts) else None
            md = lambda d: f"{int(d[5:7])}/{int(d[8:10])}"
            lab = (f"since {md(st)}" if en is None else f"{md(st)}\u2013{md(en)}" if st else f"before {md(en)}")
            if en is not None and st:  # end label is the day before the next change
                lab = f"{md(st)}\u2013{md((dt.date.fromisoformat(en) - dt.timedelta(days=1)).isoformat())}"
            types = {}
            for ty in ("nature", "hear", "tomorrow", "promo"):
                vs = sorted(x["v"] for x in posts
                            if x.get("p") == plat and x.get("type") == ty and x.get("t") and x.get("v") is not None
                            and (x.get("age") or 0) >= min_age
                            and (st is None or x["t"][:10] >= st) and (en is None or x["t"][:10] < en))
                if vs:
                    n = len(vs)
                    types[ty] = {"n": n, "tot": sum(vs), "med": vs[n // 2] if n % 2 else round((vs[n // 2 - 1] + vs[n // 2]) / 2)}
            if types:
                periods.append({"label": lab, "types": types})
        out[plat] = {"periods": periods[::-1], "min_age": min_age}  # newest period first
    return out


def build_compare(posts_path, rss, cfg, now):
    """Everything the Compare tab shows, worked out from posts.json and the RSS files so it refreshes every night.
    Two windows of the same length are compared: the latest `window_days` of posts that are old enough to count
    (min_age_days), and the same number of days just before. Days listed in cfg['exclude'] are left out."""
    import statistics as stt
    posts = json.loads(posts_path.read_text(encoding="utf-8")).get("posts", [])
    W, MIN = int(cfg.get("window_days", 28)), int(cfg.get("min_age_days", 3))
    end = now.date() - dt.timedelta(days=MIN)          # newest post day that counts
    cur0 = end - dt.timedelta(days=W - 1)
    prv1 = cur0 - dt.timedelta(days=1)
    prv0 = prv1 - dt.timedelta(days=W - 1)
    ex = cfg.get("exclude") or []
    PL = ("yt", "fb", "ig", "tt")

    def kept(x):
        if x.get("p") not in PL or not x.get("t") or x.get("v") is None or (x.get("age") or 0) < MIN:
            return False
        d = x["t"][:10]
        return not any(e["p"] == x["p"] and e["from"] <= d <= e["to"] for e in ex)

    ps = [x for x in posts if kept(x)]
    iso_ = lambda d: d.isoformat()

    def win(lo, hi, plat=None, typ=None):
        return [x for x in ps if iso_(lo) <= x["t"][:10] <= iso_(hi) and x["type"] != "episode"
                and (plat is None or x["p"] == plat) and (typ is None or x["type"] == typ)]

    def stat(lst):
        n = len(lst)
        v = sum(x["v"] for x in lst)
        e = sum((x.get("e") or 0) for x in lst)
        return {"posts": n, "views": v, "eng": e, "med": (stt.median([x["v"] for x in lst]) if n else None)}

    out = {"as_of": iso_(now.date()), "min_age": MIN, "window": W,
           "cur": [iso_(cur0), iso_(end)], "prev": [iso_(prv0), iso_(prv1)],
           "excluded": [{"p": e["p"], "from": e["from"], "to": e["to"], "why": e.get("why", "")} for e in ex]}
    out["plat"] = {p: {"cur": stat(win(cur0, end, p)), "prev": stat(win(prv0, prv1, p))} for p in PL}

    # post types, current window
    tnames = cfg.get("types") or ["nature", "hear", "promo"]
    types = {}
    for p in PL:
        types[p] = {}
        for ty in tnames:
            l = win(cur0, end, p, ty)
            if not l:
                continue
            st = stat(l)
            w = [x["watch"] for x in l if x.get("watch")]
            types[p][ty] = {"n": st["posts"], "med": st["med"], "views": st["views"],
                            "eng_pct": round(100 * st["eng"] / st["views"], 1) if st["views"] else None,
                            "watch": round(sum(w) / len(w), 1) if w else None}
    out["types"] = types

    # time of day: last 6 weeks, all non-episode posts (so there are enough of them)
    h0 = end - dt.timedelta(days=41)
    hours = {}
    for p in PL:
        b = {}
        for x in win(h0, end, p):
            b.setdefault(x["t"][11:13], []).append(x["v"])
        hours[p] = [[int(k), len(v), stt.median(v)] for k, v in sorted(b.items()) if len(v) >= 5]
    out["hours"] = {"since": iso_(h0), "by": hours}
    # same, nature posts only, so a gap is not just a different type of post
    nh = {}
    for p in PL:
        b = {}
        for x in win(h0, end, p, "nature"):
            b.setdefault(x["t"][11:13], []).append(x["v"])
        nh[p] = [[int(k), len(v), stt.median(v)] for k, v in sorted(b.items()) if len(v) >= 5]
    out["hours_nature"] = nh

    # YouTube: long-form vs Shorts
    yl = [x for x in posts if x.get("p") == "yt" and x.get("type") == "episode"]
    ysh = [x for x in posts if x.get("p") == "yt" and x.get("type") != "episode" and (x.get("age") or 0) >= MIN]
    hrs = lambda l: round(sum((x.get("v") or 0) * (x.get("watch") or 0) for x in l) / 3600, 1)
    out["yt_long"] = {"videos": len(yl), "views": sum(x.get("v") or 0 for x in yl), "hours": hrs(yl),
                      "last": max((x["t"][:10] for x in yl), default=None),
                      "short_views": sum(x["v"] for x in ysh), "short_hours": hrs(ysh)}

    # podcast side
    daily = {d: v for d, v in (rss.get("daily") or [])}
    soc = {}
    for x in ps:
        soc.setdefault(x["t"][:10], {}).setdefault(x["p"], 0)
        soc[x["t"][:10]][x["p"]] += x["v"]
    r = {"as_of": rss.get("as_of")}
    if daily:
        ks = sorted(daily)
        d0 = dt.date.fromisoformat(ks[0])
        wk = {}
        for k in ks:
            d = dt.date.fromisoformat(k)
            m = d - dt.timedelta(days=d.weekday())
            if m < d0:
                continue
            w = wk.setdefault(iso_(m), {"d": iso_(m), "dl": 0, "days": 0, "soc": 0})
            w["dl"] += daily[k]; w["days"] += 1
            w["soc"] += sum(soc.get(k, {}).values())
        weeks = [w for w in wk.values() if w["days"] == 7]
        for w in weeks:
            w["per1k"] = round(1000 * w["dl"] / w["soc"], 1) if w["soc"] else None
        r["weeks"] = sorted(weeks, key=lambda w: w["d"])
        # average downloads by weekday over the last 4 full weeks
        last = [k for k in ks if k >= iso_(dt.date.fromisoformat(ks[-1]) - dt.timedelta(days=27))]
        dw = {i: [] for i in range(7)}
        for k in last:
            dw[dt.date.fromisoformat(k).weekday()].append(daily[k])
        r["dow"] = [[DOWS[(i + 1) % 7] if False else ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][i],
                     round(sum(v) / len(v), 1) if v else None] for i, v in dw.items()]
        # best download days and what went out the day before
        top = []
        for k in sorted(ks, key=lambda k: -daily[k])[:6]:
            pv = iso_(dt.date.fromisoformat(k) - dt.timedelta(days=1))
            pp = [x for x in ps if x["t"][:10] == pv and x["type"] != "episode"]
            best = max(pp, key=lambda x: x["v"], default=None)
            top.append({"d": k, "dl": daily[k], "prev": soc.get(pv, {}),
                        "best": ({"p": best["p"], "type": best["type"], "v": best["v"], "x": (best.get("x") or "")[:60]} if best else None)})
        r["top_days"] = top
        # downloads by window
        c = [daily[k] for k in ks if iso_(cur0) <= k <= iso_(end)]
        pv_ = [daily[k] for k in ks if iso_(prv0) <= k <= iso_(prv1)]
        r["win"] = {"cur": sum(c), "prev": sum(pv_) if len(pv_) >= W - 2 else None}
        r["days_saved"] = len(ks)
    out["rss"] = r
    return out


def label(now):
    h = now.hour % 12 or 12
    return f"{DOWS[now.weekday()]} {now.month}/{now.day} {h}:{now.minute:02d} {'AM' if now.hour < 12 else 'PM'}"


def main():
    now = dt.datetime.now(TZ)
    yday = now.date() - dt.timedelta(days=1)
    history = load(HERE / "history.json", {"posts": {}})
    prev = load(HERE / "data.json", {})
    prev_by_key = {p["key"]: p for p in prev.get("platforms", [])}
    prev_day = prev.get("updated_date")
    prev_short = None
    if prev_day:
        d = dt.date.fromisoformat(prev_day)
        prev_short = f"{d.month}/{d.day}"

    results, failures = {}, {}

    for key, fn in (("yt", fetch_youtube), ("fb", fetch_facebook)):
        try:
            results[key] = fn(yday)
        except Exception as ex:  # keep going; one source must not sink the page
            failures[key] = clean(ex)

    try:
        locked = update_history(history, yday)
        results.update(buffer_entries(history, locked, yday))
    except Exception as ex:
        for k in ("ig", "tt", "pin"):
            failures[k] = clean(ex)
        # still rebuild what history already knows so the page is not stale
        results.update(buffer_entries(history, {}, yday))
        for k in ("ig", "tt", "pin"):
            if results[k].get("daily"):
                results[k]["stale"] = prev_short or "last run"

    names = {"yt": "YouTube", "fb": "Facebook", "ig": "Instagram", "tt": "TikTok", "pin": "Pinterest"}
    vias = {"yt": "YouTube API", "fb": "Facebook API", "ig": "Buffer", "tt": "Buffer", "pin": "Buffer"}
    platforms = []
    for key in ("yt", "fb", "ig", "tt", "pin"):
        if key in results:
            platforms.append(results[key])
            continue
        old = prev_by_key.get(key)
        if old and old.get("daily"):
            old = dict(old)
            old["stale"] = old.get("stale") or prev_short or "last run"
            platforms.append(old)
        else:
            platforms.append(empty_entry(key, names[key], vias[key]))

    for key, why in failures.items():
        print(f"::warning::{names[key]} not updated: {why}")
        NOTES.append(f"{names[key]} not updated: {why}")

    fb_page_list, fb_rows = None, None
    data_yt_posts = None
    try:
        fb_page_list, fb_rows = fetch_facebook_posts(now)  # extra detail for diagnosing Facebook; never allowed to affect the page
    except Exception as ex:
        msg = clean(ex)
        print(f"::warning::Facebook post list not available: {msg}")
        NOTES.append(f"Facebook post list not available: {msg}")

    # Per-post numbers for every platform. Each step is on its own: a failure only
    # leaves a note, never touches the page or the other platforms.
    post_notes = []
    try:
        per_post.fetch_youtube_posts(history, youtube_auth(), http, dt.date(2024, 1, 1), yday, TZ, post_notes, clean)
    except Exception as ex:
        post_notes.append(f"YouTube per-video not available: {clean(ex)}")
    if fb_rows:
        try:
            per_post.save_facebook_posts(history, fb_rows, yday, TZ, post_notes)
        except Exception as ex:
            post_notes.append(f"Facebook per-post not saved: {clean(ex)}")
    try:
        n = per_post.write_posts(HERE / "posts.json", history, now, post_notes)
        NOTES.append(f"posts.json: {n} posts; " + "; ".join(post_notes)[:400])
        yt_page = build_yt_page_list(HERE / "posts.json", now)
        if yt_page:
            data_yt_posts = yt_page
    except Exception as ex:
        print(f"::warning::posts.json not written: {clean(ex)}")
        NOTES.append(f"posts.json not written: {clean(ex)}")

    if not any(p.get("daily") for p in platforms):
        print("::error::No channel produced numbers; leaving the page as it was.")
        sys.exit(1)

    data = {"updated": label(now), "updated_date": iso(now.date()), "platforms": platforms, "notes": NOTES}
    if fb_page_list:
        data["fb_posts"] = fb_page_list
    if data_yt_posts:
        data["yt_posts"] = data_yt_posts
    try:
        evs = load(HERE / "events.json", {}).get("events") or []
        data["by_type"] = build_type_table(HERE / "posts.json", evs, now)
    except Exception as ex:
        NOTES.append(f"Post-type table not built: {clean(ex)}")
    try:
        data["compare"] = build_compare(HERE / "posts.json", load(HERE / "rss" / "rss.json", {}) | {"daily": (load(HERE / "rss" / "daily.json", {}) or {}).get("daily") or []},
                                        load(HERE / "compare_config.json", {}), now)
        data["compare"]["decisions"] = load(HERE / "decisions.json", {})
    except Exception as ex:
        NOTES.append(f"Compare tab not built: {clean(ex)}")
    goal = load(HERE / "goal.json", {})
    if goal.get("interactions"):
        data["goal"] = {"interactions": goal["interactions"], "views": goal.get("views")}
    rss = load(HERE / "rss" / "rss.json", {})
    if rss.get("downloads"):
        rss["history"] = load(HERE / "rss" / "history.json", {})
        rss["daily"] = (load(HERE / "rss" / "daily.json", {}) or {}).get("daily") or []  # optional backfill [["YYYY-MM-DD", downloads], ...]
        try:
            # Link the top downloaded episodes (rss.top, else the single top30) to posts from the day before and release day.
            tops = sorted(rss.get("top") or ([rss["top30"]] if rss.get("top30") else []), key=lambda x: -(x.get("n") or 0))[:10]
            by_title = {e.get("title"): e.get("date") for e in rss.get("episodes") or []}
            plist = (load(HERE / "posts.json", {}) or {}).get("posts") or []
            linked = []
            for t in tops:
                d = t.get("date") or by_title.get(t.get("title"))
                posts = []
                if d:
                    prev = (dt.date.fromisoformat(d) - dt.timedelta(days=1)).isoformat()
                    posts = [{"p": x["p"], "type": x.get("type"), "v": x.get("v") or 0, "e": x.get("e") or 0, "day": x["t"][:10]}
                             for x in plist if x.get("p") in ("yt", "fb", "ig", "tt") and x.get("t", "")[:10] in (prev, d)]
                linked.append({"title": t.get("title"), "n": t.get("n"), "date": d, "posts": posts})
            rss["top_posts"] = linked
        except Exception as ex:
            NOTES.append(f"Top episodes link not built: {clean(ex)}")
        data["rss"] = rss
    ev = load(HERE / "events.json", {}).get("events")
    if isinstance(ev, list):
        data["events"] = ev  # dates when the posting method changed (edit events.json)
    (HERE / "data.json").write_text(json.dumps(data, indent=1), encoding="utf-8")
    (HERE / "history.json").write_text(json.dumps(history, separators=(",", ":")), encoding="utf-8")

    page = (HERE / "template.html").read_text(encoding="utf-8")
    blob = json.dumps(data, separators=(",", ":")).replace("</", "<\\/")
    assert page.count("__DATA_JSON__") == 1
    (HERE / "index.html").write_text(page.replace("__DATA_JSON__", blob), encoding="utf-8")

    for p in platforms:
        status = "ok" if p["key"] in results else ("kept last night's" if p.get("daily") else "empty")
        week = p["daily"] and sum(x["v"] or 0 for x in p["daily"][7:])
        print(f"{p['name']:<10} {status:<18} last 7 days views: {week if p['daily'] else '-'}")


if __name__ == "__main__":
    main()
