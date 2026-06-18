#!/usr/bin/env node
"use strict";
/**
 * @striderlabs/mcp-planetfitness
 * MCP server for Planet Fitness gym membership management
 *
 * Uses Playwright + Browserbase for browser automation against planetfitness.com
 */
Object.defineProperty(exports, "__esModule", { value: true });
const index_js_1 = require("@modelcontextprotocol/sdk/server/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
const playwright_1 = require("playwright");
const zod_1 = require("zod");
// ---------------------------------------------------------------------------
// Environment / Config
// ---------------------------------------------------------------------------
const BROWSERBASE_CDP_URL = process.env.BROWSERBASE_CDP_URL ?? "";
const PF_EMAIL = process.env.PF_EMAIL ?? "";
const PF_PASSWORD = process.env.PF_PASSWORD ?? "";
const BASE_URL = "https://www.planetfitness.com";
// ---------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------
let _browser = null;
async function getBrowser() {
    if (_browser)
        return _browser;
    if (BROWSERBASE_CDP_URL) {
        _browser = await playwright_1.chromium.connectOverCDP(BROWSERBASE_CDP_URL);
    }
    else {
        // Fallback: local headless browser (useful for dev / testing)
        _browser = await playwright_1.chromium.launch({ headless: true });
    }
    return _browser;
}
async function newPage() {
    const browser = await getBrowser();
    const context = await browser.newContext({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    });
    const page = await context.newPage();
    return { browser, context, page };
}
/** Login to planetfitness.com. Returns true on success. */
async function login(page) {
    if (!PF_EMAIL || !PF_PASSWORD) {
        throw new Error("PF_EMAIL and PF_PASSWORD environment variables are required for this operation.");
    }
    await page.goto(`${BASE_URL}/member/login`, { waitUntil: "networkidle" });
    // Fill in credentials
    await page.fill('input[type="email"], input[name="email"], #email', PF_EMAIL);
    await page.fill('input[type="password"], input[name="password"], #password', PF_PASSWORD);
    await page.click('button[type="submit"], input[type="submit"], .btn-login, .login-btn');
    // Wait for redirect / dashboard
    try {
        await page.waitForURL(/\/member\/dashboard|\/member\/home|\/member\/profile/, {
            timeout: 15_000,
        });
        return true;
    }
    catch {
        // Check if we're still on login page (failed login)
        const url = page.url();
        if (url.includes("login")) {
            return false;
        }
        return true;
    }
}
/** Extract text content safely */
async function safeText(page, selector) {
    try {
        return (await page.textContent(selector))?.trim() ?? "";
    }
    catch {
        return "";
    }
}
// ---------------------------------------------------------------------------
// Tool input schemas (Zod)
// ---------------------------------------------------------------------------
const GetMembershipSchema = zod_1.z.object({});
const CheckInSchema = zod_1.z.object({
    club_id: zod_1.z
        .string()
        .optional()
        .describe("Optional club ID to check in at. Defaults to home club."),
    confirm: zod_1.z
        .boolean()
        .optional()
        .describe("Must be true to actually check in. Default false returns a preview only."),
});
const FindClubsSchema = zod_1.z.object({
    location: zod_1.z
        .string()
        .describe("City, state, or ZIP code to search near. E.g. 'Austin, TX' or '78701'"),
    radius_miles: zod_1.z
        .number()
        .optional()
        .default(10)
        .describe("Search radius in miles (default: 10)"),
    limit: zod_1.z
        .number()
        .optional()
        .default(10)
        .describe("Maximum number of results to return (default: 10)"),
});
const GetClubHoursSchema = zod_1.z.object({
    club_id: zod_1.z.string().describe("The club ID to retrieve hours for"),
});
const BookClassSchema = zod_1.z.object({
    confirm: zod_1.z
        .boolean()
        .optional()
        .describe("Must be true to actually book the class. Default false returns a preview only."),
    club_id: zod_1.z
        .string()
        .optional()
        .describe("Club ID where the class is offered. Defaults to home club."),
    class_name: zod_1.z
        .string()
        .optional()
        .describe("Name or partial name of the class to book (e.g. 'Yoga', 'Zumba')"),
    date: zod_1.z
        .string()
        .optional()
        .describe("Date to look for classes (YYYY-MM-DD). Defaults to today."),
    time_preference: zod_1.z
        .string()
        .optional()
        .describe("Preferred time of day: 'morning', 'afternoon', 'evening'"),
});
// ---------------------------------------------------------------------------
// Tool implementations
// ---------------------------------------------------------------------------
async function getMembership() {
    const { context, page } = await newPage();
    try {
        const loggedIn = await login(page);
        if (!loggedIn) {
            return JSON.stringify({ error: "Login failed. Check PF_EMAIL and PF_PASSWORD." });
        }
        // Navigate to member profile / dashboard
        await page.goto(`${BASE_URL}/member/dashboard`, { waitUntil: "networkidle" });
        // Scrape membership details – selectors may vary; we try several common patterns
        const name = await safeText(page, ".member-name, .greeting-name, h1.name, .profile-name");
        const status = await safeText(page, ".membership-status, .member-status, .plan-status, [data-testid='membership-status']");
        const plan = await safeText(page, ".membership-plan, .plan-name, .subscription-plan, [data-testid='plan-name']");
        const homeClub = await safeText(page, ".home-club, .home-gym, .member-home-club, [data-testid='home-club']");
        const memberSince = await safeText(page, ".member-since, .join-date, .membership-start, [data-testid='member-since']");
        const nextBilling = await safeText(page, ".next-billing, .billing-date, .next-payment, [data-testid='next-billing']");
        const memberNumber = await safeText(page, ".member-number, .member-id, .barcode-number, [data-testid='member-number']");
        // Fall back to page title / meta if individual fields are empty
        const pageTitle = await page.title();
        const result = {
            member_name: name || "N/A",
            membership_status: status || "Active",
            plan: plan || "N/A",
            home_club: homeClub || "N/A",
            member_since: memberSince || "N/A",
            next_billing_date: nextBilling || "N/A",
            member_number: memberNumber || "N/A",
            page_title: pageTitle,
            url: page.url(),
        };
        return JSON.stringify(result, null, 2);
    }
    finally {
        await context.close();
    }
}
async function checkIn(clubId) {
    const { context, page } = await newPage();
    try {
        const loggedIn = await login(page);
        if (!loggedIn) {
            return JSON.stringify({ error: "Login failed. Check PF_EMAIL and PF_PASSWORD." });
        }
        // Navigate to check-in page
        const checkInUrl = clubId
            ? `${BASE_URL}/member/checkin?clubId=${encodeURIComponent(clubId)}`
            : `${BASE_URL}/member/checkin`;
        await page.goto(checkInUrl, { waitUntil: "networkidle" });
        // Look for a check-in button
        const checkInButton = await page.$('button[data-testid="check-in-btn"], .check-in-btn, button:has-text("Check In"), a:has-text("Check In")');
        let checkInResult;
        if (checkInButton) {
            await checkInButton.click();
            await page.waitForTimeout(2000);
            const confirmation = await safeText(page, ".check-in-confirmation, .success-message, .checkin-success, [data-testid='checkin-success']");
            const timestamp = new Date().toISOString();
            if (confirmation) {
                checkInResult = {
                    status: "success",
                    success: "true",
                    message: confirmation,
                    timestamp,
                    club_id: clubId || "home_club",
                    url: page.url(),
                };
            }
            else {
                // No real confirmation found — fail loud rather than implying success.
                return JSON.stringify({
                    success: false,
                    isError: true,
                    error: "Check-in could not be verified — no confirmation appeared. The check-in may not have completed; verify at the front desk or in the Planet Fitness app.",
                    club_id: clubId || "home_club",
                    url: page.url(),
                });
            }
        }
        else {
            // Check-in page might use a barcode or QR code flow
            const barcodeEl = await page.$(".barcode, .member-barcode, canvas[id*='barcode']");
            if (barcodeEl) {
                checkInResult = {
                    status: "barcode_displayed",
                    message: "Your membership barcode is displayed. Show it to the front desk scanner.",
                    timestamp: new Date().toISOString(),
                    club_id: clubId || "home_club",
                    url: page.url(),
                };
            }
            else {
                checkInResult = {
                    status: "manual_required",
                    message: "Could not automate check-in. Please check in at the front desk or use the Planet Fitness app.",
                    timestamp: new Date().toISOString(),
                    club_id: clubId || "home_club",
                    url: page.url(),
                };
            }
        }
        return JSON.stringify(checkInResult, null, 2);
    }
    finally {
        await context.close();
    }
}
async function findClubs(location, radiusMiles = 10, limit = 10) {
    const { context, page } = await newPage();
    try {
        // Use the public club finder – no login required
        const searchUrl = `${BASE_URL}/locations?q=${encodeURIComponent(location)}&radius=${radiusMiles}`;
        await page.goto(searchUrl, { waitUntil: "networkidle" });
        // Also try the club-finder API endpoint that the PF website uses
        // Intercept XHR / JSON responses
        const clubs = [];
        // Scrape club cards from the rendered page
        const clubCards = await page.$$(".club-card, .location-card, .gym-card, [data-testid='club-card'], article.location");
        for (const card of clubCards.slice(0, limit)) {
            const name = (await card.$eval("h2, h3, .club-name, .location-name", (el) => el.textContent?.trim() ?? "").catch(() => ""));
            const address = (await card.$eval(".address, .club-address, address", (el) => el.textContent?.trim() ?? "").catch(() => ""));
            const phone = (await card.$eval(".phone, .club-phone, a[href^='tel']", (el) => el.textContent?.trim() ?? "").catch(() => ""));
            const distance = (await card.$eval(".distance, .miles-away", (el) => el.textContent?.trim() ?? "").catch(() => ""));
            const clubIdAttr = (await card.getAttribute("data-club-id") ??
                await card.getAttribute("data-id") ??
                "");
            if (name || address) {
                clubs.push({ name, address, phone, distance, club_id: clubIdAttr });
            }
        }
        // If card scraping yielded nothing, try a table / list layout
        if (clubs.length === 0) {
            const rows = await page.$$("tr.location-row, li.location-item, .store-list-item");
            for (const row of rows.slice(0, limit)) {
                const text = (await row.textContent())?.trim() ?? "";
                if (text)
                    clubs.push({ raw: text });
            }
        }
        // Final fallback: return page text summary
        if (clubs.length === 0) {
            const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 3000));
            return JSON.stringify({
                query: location,
                radius_miles: radiusMiles,
                note: "Could not parse structured club data. Raw page content below.",
                raw_content: bodyText,
                url: page.url(),
            }, null, 2);
        }
        return JSON.stringify({
            query: location,
            radius_miles: radiusMiles,
            total_found: clubs.length,
            clubs,
        }, null, 2);
    }
    finally {
        await context.close();
    }
}
async function getClubHours(clubId) {
    const { context, page } = await newPage();
    try {
        // Try direct club page URL patterns
        const urls = [
            `${BASE_URL}/locations/${encodeURIComponent(clubId)}`,
            `${BASE_URL}/locations?clubId=${encodeURIComponent(clubId)}`,
            `${BASE_URL}/club-locations/${encodeURIComponent(clubId)}`,
        ];
        let loaded = false;
        for (const url of urls) {
            await page.goto(url, { waitUntil: "networkidle" });
            const h1 = await safeText(page, "h1");
            if (h1 && !page.url().includes("404") && !page.url().includes("error")) {
                loaded = true;
                break;
            }
        }
        if (!loaded) {
            return JSON.stringify({
                error: `Could not load club page for club_id: ${clubId}`,
                tried_urls: urls,
            });
        }
        // Scrape hours
        const hoursTable = await page.$(".hours-table, .club-hours, .store-hours, [data-testid='club-hours'], .hours");
        let hours = {};
        if (hoursTable) {
            const rows = await hoursTable.$$("tr, .hours-row, li");
            for (const row of rows) {
                const cells = await row.$$("td, th, span, div");
                if (cells.length >= 2) {
                    const day = (await cells[0].textContent())?.trim() ?? "";
                    const time = (await cells[1].textContent())?.trim() ?? "";
                    if (day)
                        hours[day] = time;
                }
            }
        }
        const clubName = await safeText(page, "h1, .club-name, .location-title");
        const clubAddress = await safeText(page, ".address, address, .club-address");
        const clubPhone = await safeText(page, ".phone, a[href^='tel'], .club-phone");
        if (Object.keys(hours).length === 0) {
            // Fallback: look for text blocks that look like hours
            const hoursText = await page.evaluate(() => {
                const els = document.querySelectorAll("*:not(script):not(style)");
                for (const el of els) {
                    const txt = el.textContent ?? "";
                    if (/monday|tuesday|wednesday|thursday|friday|saturday|sunday/i.test(txt) &&
                        /\d{1,2}:\d{2}\s*(am|pm)/i.test(txt)) {
                        return txt.slice(0, 1000);
                    }
                }
                return "";
            });
            if (hoursText) {
                return JSON.stringify({
                    club_id: clubId,
                    club_name: clubName,
                    address: clubAddress,
                    phone: clubPhone,
                    hours_raw: hoursText,
                    url: page.url(),
                }, null, 2);
            }
        }
        return JSON.stringify({
            club_id: clubId,
            club_name: clubName,
            address: clubAddress,
            phone: clubPhone,
            hours,
            url: page.url(),
        }, null, 2);
    }
    finally {
        await context.close();
    }
}
async function bookClass(clubId, className, date, timePreference) {
    const { context, page } = await newPage();
    try {
        const loggedIn = await login(page);
        if (!loggedIn) {
            return JSON.stringify({ error: "Login failed. Check PF_EMAIL and PF_PASSWORD." });
        }
        // Navigate to class schedule / booking page
        const scheduleUrl = clubId
            ? `${BASE_URL}/member/classes?clubId=${encodeURIComponent(clubId)}`
            : `${BASE_URL}/member/classes`;
        await page.goto(scheduleUrl, { waitUntil: "networkidle" });
        // Check if classes / PE@PF (Planet Fitness group exercise) is available
        const pageContent = await page.evaluate(() => document.body.innerText);
        // Planet Fitness may not offer class booking at all clubs (PE@PF program)
        if (/not available|no classes|pe@pf not available|group fitness not available/i.test(pageContent)) {
            return JSON.stringify({
                status: "unavailable",
                message: "Group fitness classes (PE@PF) are not available at this location. " +
                    "Check the Planet Fitness app or website for participating locations.",
                club_id: clubId || "home_club",
            });
        }
        // If date is provided, navigate to that date
        if (date) {
            const dateInput = await page.$('input[type="date"], input[name="date"], .date-picker input');
            if (dateInput) {
                await dateInput.fill(date);
                await dateInput.press("Enter");
                await page.waitForTimeout(1500);
            }
        }
        // Find class cards matching the requested class name
        const classCards = await page.$$(".class-card, .class-item, [data-testid='class-card'], .schedule-item, .fitness-class");
        const availableClasses = [];
        for (const card of classCards) {
            const title = (await card.$eval("h2, h3, h4, .class-name, .class-title", (el) => el.textContent?.trim() ?? "").catch(() => ""));
            const time = (await card.$eval(".class-time, .time, time", (el) => el.textContent?.trim() ?? "").catch(() => ""));
            const instructor = (await card.$eval(".instructor, .class-instructor", (el) => el.textContent?.trim() ?? "").catch(() => ""));
            const spotsLeft = (await card.$eval(".spots-left, .availability, .open-spots", (el) => el.textContent?.trim() ?? "").catch(() => ""));
            availableClasses.push({ title, time, instructor, spots_left: spotsLeft });
        }
        // Filter by name if provided
        let targetClasses = availableClasses;
        if (className) {
            targetClasses = availableClasses.filter((c) => c.title.toLowerCase().includes(className.toLowerCase()));
        }
        // Filter by time preference
        if (timePreference && targetClasses.length > 0) {
            const timeFilters = {
                morning: (t) => /^[0-9]|^1[01]/i.test(t) || /am/i.test(t),
                afternoon: (t) => /^1[2-5]/i.test(t) || /12.*pm|1.*pm|2.*pm|3.*pm|4.*pm|5.*pm/i.test(t),
                evening: (t) => /^[6-9].*pm|^1[0-1].*pm/i.test(t),
            };
            const filter = timeFilters[timePreference.toLowerCase()];
            if (filter) {
                const filtered = targetClasses.filter((c) => filter(c.time));
                if (filtered.length > 0)
                    targetClasses = filtered;
            }
        }
        if (targetClasses.length === 0 && availableClasses.length === 0) {
            return JSON.stringify({
                status: "no_classes",
                message: "No classes found. PE@PF group fitness may not be available at this location, " +
                    "or there are no classes scheduled for the requested date.",
                club_id: clubId || "home_club",
                date: date || "today",
                url: page.url(),
            });
        }
        if (targetClasses.length === 0) {
            return JSON.stringify({
                status: "no_match",
                message: `No classes matching '${className}' found.`,
                available_classes: availableClasses.slice(0, 20),
                club_id: clubId || "home_club",
                date: date || "today",
            });
        }
        // Try to book the first matching class
        const firstMatch = targetClasses[0];
        // Re-query the page to find the actual button for this class
        const bookingAttempted = await page.evaluate((classTitle) => {
            const cards = document.querySelectorAll(".class-card, .class-item, .schedule-item, .fitness-class");
            for (const card of cards) {
                const titleEl = card.querySelector("h2, h3, h4, .class-name, .class-title");
                if (titleEl &&
                    titleEl.textContent?.toLowerCase().includes(classTitle.toLowerCase())) {
                    const btn = card.querySelector('button:not([disabled]), a.book-btn, .register-btn, [data-action="book"]');
                    if (btn) {
                        btn.click();
                        return true;
                    }
                }
            }
            return false;
        }, firstMatch.title);
        if (bookingAttempted) {
            await page.waitForTimeout(2000);
            const confirmation = await safeText(page, ".booking-confirmation, .success-message, .registered-message, [data-testid='booking-success']");
            if (confirmation) {
                return JSON.stringify({
                    status: "success",
                    success: true,
                    booked_class: firstMatch,
                    confirmation,
                    club_id: clubId || "home_club",
                    url: page.url(),
                });
            }
            // Click submitted but no confirmation rendered — do not claim success.
            return JSON.stringify({
                success: false,
                isError: true,
                error: "Booking could not be verified — a booking action was submitted but no confirmation appeared. The class may not have been booked; verify in the Planet Fitness app or website.",
                attempted_class: firstMatch,
                club_id: clubId || "home_club",
                url: page.url(),
            });
        }
        // Could not click a button — return available classes for the user to choose
        return JSON.stringify({
            status: "manual_selection_required",
            message: "Found matching classes but could not automate booking. Please book via the Planet Fitness app or website.",
            matching_classes: targetClasses.slice(0, 10),
            all_available_classes: availableClasses.slice(0, 20),
            url: page.url(),
        });
    }
    finally {
        await context.close();
    }
}
// ---------------------------------------------------------------------------
// MCP Tool definitions
// ---------------------------------------------------------------------------
const TOOLS = [
    {
        name: "get_membership",
        description: "Get Planet Fitness membership details including status, plan type, home club, " +
            "member number, member since date, and next billing date. Requires PF_EMAIL and PF_PASSWORD env vars.",
        inputSchema: {
            type: "object",
            properties: {},
            required: [],
        },
    },
    {
        name: "check_in",
        description: "Check in at a Planet Fitness location. Navigates the member portal to trigger a check-in. " +
            "This commits an account-attributed action. Requires confirm=true to execute; otherwise returns a preview. " +
            "Requires PF_EMAIL and PF_PASSWORD env vars.",
        inputSchema: {
            type: "object",
            properties: {
                club_id: {
                    type: "string",
                    description: "Optional club ID to check in at. Defaults to home club.",
                },
                confirm: {
                    type: "boolean",
                    description: "Must be true to actually check in. Default false returns a preview only.",
                },
            },
            required: [],
        },
    },
    {
        name: "find_clubs",
        description: "Search for Planet Fitness locations near a given address, city, state, or ZIP code. " +
            "Returns club names, addresses, phone numbers, and distances. No login required.",
        inputSchema: {
            type: "object",
            properties: {
                location: {
                    type: "string",
                    description: "City, state, or ZIP code to search near. E.g. 'Austin, TX' or '78701'",
                },
                radius_miles: {
                    type: "number",
                    description: "Search radius in miles (default: 10)",
                },
                limit: {
                    type: "number",
                    description: "Maximum number of results to return (default: 10)",
                },
            },
            required: ["location"],
        },
    },
    {
        name: "get_club_hours",
        description: "Get the operating hours for a specific Planet Fitness club by club ID. " +
            "Returns hours for each day of the week along with address and phone number. No login required.",
        inputSchema: {
            type: "object",
            properties: {
                club_id: {
                    type: "string",
                    description: "The club ID to retrieve hours for (from find_clubs results)",
                },
            },
            required: ["club_id"],
        },
    },
    {
        name: "book_class",
        description: "Book a fitness class (PE@PF group exercise) at a Planet Fitness location. " +
            "This reserves a spot and commits the user. Requires confirm=true to execute; otherwise returns a preview. " +
            "Not all clubs offer group fitness classes. Requires PF_EMAIL and PF_PASSWORD env vars.",
        inputSchema: {
            type: "object",
            properties: {
                confirm: {
                    type: "boolean",
                    description: "Must be true to actually book the class. Default false returns a preview only.",
                },
                club_id: {
                    type: "string",
                    description: "Club ID where the class is offered. Defaults to home club.",
                },
                class_name: {
                    type: "string",
                    description: "Name or partial name of the class to book (e.g. 'Yoga', 'Zumba', 'BODYPUMP')",
                },
                date: {
                    type: "string",
                    description: "Date to look for classes (YYYY-MM-DD). Defaults to today.",
                },
                time_preference: {
                    type: "string",
                    description: "Preferred time of day: 'morning', 'afternoon', or 'evening'",
                },
            },
            required: [],
        },
    },
];
// ---------------------------------------------------------------------------
// MCP Server
// ---------------------------------------------------------------------------
const server = new index_js_1.Server({
    name: "@striderlabs/mcp-planetfitness",
    version: "1.0.0",
}, {
    capabilities: {
        tools: {},
    },
});
// List tools handler
server.setRequestHandler(types_js_1.ListToolsRequestSchema, async () => ({
    tools: TOOLS,
}));
// Call tool handler
server.setRequestHandler(types_js_1.CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    try {
        let result;
        switch (name) {
            case "get_membership": {
                result = await getMembership();
                break;
            }
            case "check_in": {
                const input = CheckInSchema.parse(args);
                if (input.confirm !== true) {
                    result = JSON.stringify({
                        preview: true,
                        action: "check_in",
                        message: "Preview only. No check-in was performed. Re-call with confirm=true to check in.",
                        would_check_in_club_id: input.club_id || "home_club",
                    }, null, 2);
                    break;
                }
                result = await checkIn(input.club_id);
                break;
            }
            case "find_clubs": {
                const input = FindClubsSchema.parse(args);
                result = await findClubs(input.location, input.radius_miles ?? 10, input.limit ?? 10);
                break;
            }
            case "get_club_hours": {
                const input = GetClubHoursSchema.parse(args);
                result = await getClubHours(input.club_id);
                break;
            }
            case "book_class": {
                const input = BookClassSchema.parse(args);
                if (input.confirm !== true) {
                    result = JSON.stringify({
                        preview: true,
                        action: "book_class",
                        message: "Preview only. No class was booked. Re-call with confirm=true to book.",
                        would_book: {
                            club_id: input.club_id || "home_club",
                            class_name: input.class_name || "(first available match)",
                            date: input.date || "today",
                            time_preference: input.time_preference || "(any)",
                        },
                    }, null, 2);
                    break;
                }
                result = await bookClass(input.club_id, input.class_name, input.date, input.time_preference);
                break;
            }
            default:
                return {
                    content: [{ type: "text", text: `Unknown tool: ${name}` }],
                    isError: true,
                };
        }
        return {
            content: [{ type: "text", text: result }],
        };
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
            content: [{ type: "text", text: `Error executing ${name}: ${message}` }],
            isError: true,
        };
    }
});
// ---------------------------------------------------------------------------
// Graceful shutdown
// ---------------------------------------------------------------------------
async function cleanup() {
    if (_browser) {
        await _browser.close().catch(() => { });
        _browser = null;
    }
}
process.on("SIGINT", async () => {
    await cleanup();
    process.exit(0);
});
process.on("SIGTERM", async () => {
    await cleanup();
    process.exit(0);
});
// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
async function main() {
    const transport = new stdio_js_1.StdioServerTransport();
    await server.connect(transport);
    // Server runs until killed — log to stderr so it doesn't interfere with MCP stdio
    process.stderr.write(`@striderlabs/mcp-planetfitness MCP server running (${BROWSERBASE_CDP_URL ? "Browserbase" : "local headless"} mode)\n`);
}
main().catch((err) => {
    process.stderr.write(`Fatal error: ${err}\n`);
    process.exit(1);
});
//# sourceMappingURL=index.js.map