-- JSXGraph filter
--[[
  MIT License, see file LICENSE
]]

local EXTENSION_NAME = "JSXGraph"
local svg_counter = 0
-- Progress of the static export (out=svg): count, total and start time
local static_done, static_total, static_start = 0, 0, nil

-- Set Paths
local script_path = debug.getinfo(1, "S").source:sub(2)
local lua_dir = pandoc.path.directory(script_path)
local extension_dir = pandoc.path.directory(lua_dir)

-- Helper function to copy a table
local function copyTable(obj, seen)
    if type(obj) ~= 'table' then return obj end
    if seen and seen[obj] then return seen[obj] end
    local s = seen or {}
    local res = {}
    s[obj] = res
    for k, v in pairs(obj) do
        res[copyTable(k, s)] = copyTable(v, s)
    end
    return setmetatable(res, getmetatable(obj))
end

-- Helper function
local function isNonemptyString(x)
    return x ~= nil and type(x) == "string"
end

-- Name an option on the console whose value cannot be used; the render goes on
local function warnOption(name, value, problem)
    io.stderr:write("WARNING: JSXGraph: option " .. name .. ": '" .. value .. "' " .. problem .. "\n")
end

-- Read file
local function ioRead(file)
    local ioFile, err = io.open(file, "r")
    if not ioFile then error("Cannot open file: " .. file .. "\n" .. (err or "unknown error")) end
    local content = ioFile:read("*a")
    ioFile:close()
    return content
end

-- Write file
local function ioWrite(file, content)
    local ioFile, err = io.open(file, "w")
    if not ioFile then error("Cannot open file for writing: " .. file .. "\n" .. (err or "unknown error")) end
    ioFile:write(content)
    ioFile:close()
end

-- Directory helpers
local function dirExists(path)
    local ok, _, code = os.rename(path, path)
    if ok then return true else return code == 13 end
end

-- Create hidden directory
local function ensureHiddenDir(path)
    if dirExists(path) then return end
    if package.config:sub(1,1) == "\\" then
        os.execute('mkdir "' .. path .. '"')
        os.execute('attrib +h "' .. path .. '"')
    else
        os.execute('mkdir -p "' .. path .. '"')
    end
end

-- Temp directory, only once
local TEMP_DIR

-- Temp directory
local function getTempDir()
    if TEMP_DIR then return TEMP_DIR end
    TEMP_DIR = ".temp_jsxgraph"
    ensureHiddenDir(TEMP_DIR)
    return TEMP_DIR
end

-- UUID generator
math.randomseed(os.time())
local function uuid()
    local template = 'xxxxxxxx_xxxx_xxxx_xxxx_xxxxxxxx'
    return 'JXG' .. string.gsub(template, '[xy]', function(c)
        local r = math.random(0, 15)
        if c == 'x' then return string.format('%x', r) else return string.format('%x', (r % 4) + 8) end
    end)
end

-- Parse number
local function parseNumber(s, name)
    if not s or s == "" then return nil end
    s = s:match("^%s*(.-)%s*$")
    local n = tonumber(s)
    if not n then
        warnOption(name, s, 'is not a number and is ignored; the unit is an option of its own (e.g. width="40" unit="%")')
    end
    return n
end

-- Parse Aspect
local function parseAspect(s)
    if not s or s == "" then return 1 end
    s = s:match("^%s*(.-)%s*$")
    local a, b = s:match("([%d%.]+)%s*/%s*([%d%.]+)")
    local ratio = tonumber(s) or 0
    if a and b then ratio = (tonumber(a) or 0) / (tonumber(b) or 0) end
    if ratio > 0 and ratio < math.huge then return ratio end
    warnOption("aspect_ratio", s, "is not a positive number or a ratio like 16/9 and is ignored")
    return 1
end

-- Calculate dimensions
local function calculateDimensions(widthStr, heightStr, aspectStr)
    local width = parseNumber(widthStr, "width")
    local height = parseNumber(heightStr, "height")
    local aspect = parseAspect(aspectStr)
    if width and not height then height = width / aspect
    elseif height and not width then width = height * aspect
    elseif not width and not height then width = 500; height = width / aspect
    end
    return tostring(width), tostring(height)
end

-- Node runner
local function runNode(node_cmd)
    local project_dir = pandoc.path.directory(PANDOC_STATE.output_file or ".")
    local cd_cmd
    if package.config:sub(1,1) == "\\" then
        cd_cmd = 'cd /d "' .. project_dir .. '" && '
    else
        cd_cmd = 'cd "' .. project_dir .. '" && '
    end
    local full_cmd = cd_cmd .. node_cmd
    local ok, _, code = os.execute(full_cmd)
    if not ok or code ~= 0 then error("Node.js execution failed: " .. node_cmd) end
end

-- Join path
local function joinPath(...)
    local SEP = package.config:sub(1,1)
    return table.concat({...}, SEP)
end

-- Cache Base64 for speed
local JSXGRAPH_BASE64
local CSS_BASE64
local GRAPH_EDITOR_JS
local function loadBase64Files()
    if not JSXGRAPH_BASE64 then JSXGRAPH_BASE64 = 'data:text/javascript;base64,' .. quarto.base64.encode(ioRead(joinPath(extension_dir,"resources","js","jsxgraphcore.js"))) end
    if not CSS_BASE64 then CSS_BASE64 = 'data:text/css;base64,' .. quarto.base64.encode(ioRead(joinPath(extension_dir,"resources","css","jsxgraph.css"))) end
end

-- Pre-loader script for the interactive iframe (option src_mjx_preload)
local PRELOAD_CACHE = {}

-- Stop the render with a message. Quarto replaces the global error() by a
-- function that only logs, so the render would go on; assert() really raises.
local function failRender(message)
    assert(false, message)
end

local function trim(s)
    return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end

local function escapeHtmlAttribute(s)
    return (s:gsub("&", "&amp;"):gsub('"', "&quot;"):gsub("<", "&lt;"):gsub(">", "&gt;"))
end

-- Read a file byte for byte; nil and a reason if it cannot be read
local function readBinary(file)
    local ioFile, err = io.open(file, "rb")
    if not ioFile then return nil, err or "cannot open" end
    local content, rerr = ioFile:read("*a")
    ioFile:close()
    if not content then return nil, rerr or "cannot read" end
    return content
end

-- Directories searched for a relative local path: the directory of the input
-- document first, then the project directory (when there is a project)
local function preloadSearchDirs()
    local dirs = {}
    local input = quarto.doc and quarto.doc.input_file
    if not input and PANDOC_STATE and PANDOC_STATE.input_files then input = PANDOC_STATE.input_files[1] end
    if type(input) == "string" and input ~= "" then
        local d = pandoc.path.directory(input)
        if d == "" then d = "." end
        dirs[#dirs + 1] = d
    end
    local project = quarto.project and quarto.project.directory
    if type(project) == "string" and project ~= "" then dirs[#dirs + 1] = project end
    if #dirs == 0 then dirs[1] = "." end
    return dirs
end

-- The src of the pre-loader script: http(s) and data URLs as given, a local
-- file embedded as a data URL. Returns nil if the option is unset or empty.
-- Also used for the entries of src_jxg_pre/_post and src_css_pre/_post
-- (opt: option name for messages, mime: MIME type of an embedded file).
local function resolvePreloadSrc(value, opt, mime)
    opt = opt or "src_mjx_preload"
    mime = mime or "text/javascript"
    if type(value) ~= "string" then return nil end
    value = trim(value)
    if value == "" then return nil end

    local scheme = value:match("^(%a[%w+.-]+):")
    if scheme then
        scheme = scheme:lower()
        if scheme == "http" or scheme == "https" or scheme == "data" then return value end
        failRender("JSXGraph: option " .. opt .. " must be an http(s) or data URL or a local file path, not '" .. value .. "'")
    end

    local candidates = {}
    if pandoc.path.is_absolute(value) then
        candidates[1] = value
    else
        for _, dir in ipairs(preloadSearchDirs()) do
            candidates[#candidates + 1] = pandoc.path.normalize(pandoc.path.join({dir, value}))
        end
    end

    for _, file in ipairs(candidates) do
        local key = mime .. "|" .. file
        if PRELOAD_CACHE[key] then return PRELOAD_CACHE[key] end
        local content = readBinary(file)
        if content then
            PRELOAD_CACHE[key] = 'data:' .. mime .. ';base64,' .. quarto.base64.encode(content)
            return PRELOAD_CACHE[key]
        end
    end
    failRender("JSXGraph: option " .. opt .. ": cannot read the local file '" .. value ..
          "' (looked for: " .. table.concat(candidates, ", ") .. ")")
end

-- Additional files around the JSXGraph script and CSS (options src_jxg_pre,
-- src_jxg_post, src_css_pre, src_css_post): entries separated by whitespace,
-- loaded in the given order, each resolved like src_mjx_preload.
local SRC_EXTRA = {
    { opt = "src_jxg_pre", mime = "text/javascript" },
    { opt = "src_jxg_post", mime = "text/javascript" },
    { opt = "src_css_pre", mime = "text/css" },
    { opt = "src_css_post", mime = "text/css" }
}

-- Returns the HTML tags per option (for the iframe) and the same lists as
-- JavaScript declarations (for the SVG export).
local function resolveSrcExtra(options)
    local tags, js = {}, {}
    for _, extra in ipairs(SRC_EXTRA) do
        local html, list = {}, {}
        local value = options[extra.opt]
        if type(value) ~= "string" then value = "" end
        for entry in value:gmatch("%S+") do
            local src = resolvePreloadSrc(entry, extra.opt, extra.mime)
            if extra.mime == "text/css" then
                html[#html + 1] = '<link rel="stylesheet" href="' .. escapeHtmlAttribute(src) .. '">\n'
            else
                html[#html + 1] = '<script src="' .. escapeHtmlAttribute(src) .. '"></script>\n'
            end
            list[#list + 1] = '"' .. src:gsub('\\', '\\\\'):gsub('"', '\\"') .. '"'
        end
        tags[extra.opt] = table.concat(html)
        js[#js + 1] = 'let ' .. extra.opt .. ' = [' .. table.concat(list, ', ') .. '];\n'
    end
    js[#js + 1] = [[
function cssLinks(list) {
    return list.map((href) => '<link rel="stylesheet" href="' + href.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '">').join('\n');
}
]]
    return tags, table.concat(js)
end

-- Render JSXGraph
local function renderJsxgraph(globalOptions)

    function CodeBlock(content)
        if not content.classes:includes("jsxgraph") then return end

        local options = copyTable(globalOptions)
        local attr

        -- Global attributes
        if quarto.metadata then
            attr = quarto.metadata.get('jsxgraph')
            if type(attr) == "table" then
                for k,v in pairs(attr) do options[k] = pandoc.utils.stringify(v) end
            end
        end

        -- Pandoc keeps class="..." with the classes of the block, not with its attributes.
        -- Quarto adds number-lines if this filter runs after its own filters.
        local classes = content.classes:filter(function(c) return c ~= "jsxgraph" and c ~= "number-lines" end)
        if #classes > 0 then options.class = table.concat(classes, " ") end

        -- CodeBlock attributes
        attr = content.attr.attributes
        if type(attr) == "userdata" then
            for k,v in pairs(attr) do options[k] = pandoc.utils.stringify(v) end
        end

        -- Dimensions
        options.width, options.height = calculateDimensions(options.width, options.height, options.aspect_ratio)
        local id = uuid()
        options.uuid = id
        svg_counter = svg_counter + 1

        -- JSXGraph javascript code
        local jsxgraph = content.text
        jsxgraph = jsxgraph:gsub([[initBoard%s*%(%s*(['"])BOARDID%1%s*%)]], 'initBoard("' .. id .. '")')
        jsxgraph = jsxgraph:gsub("initBoard%(%s*BOARDID%s*,", 'initBoard("jxg_box",')
        jsxgraph = jsxgraph:gsub([[initBoard%s*%(%s*(['"])[^'"]*%1%s*,]], 'initBoard("' .. id .. '",')
        local out = 'svg'
        if quarto.doc.is_format("html") then out = options.out end
        if isNonemptyString(options.echo) then options.echo = options.echo=="true" end
        local src_extra, src_extra_js = resolveSrcExtra(options)
        -- An empty value leaves MathJax out; the page of the board cannot load a local path
        local src_mjx = trim(options.src_mjx):lower()
        if src_mjx ~= "" and not src_mjx:match("^https?:") and not src_mjx:match("^data:") then
            warnOption("src_mjx", options.src_mjx, "is not an http(s) or data URL and is not loaded")
        end
        options.class = escapeHtmlAttribute(options.class)
        options.style = escapeHtmlAttribute(options.style)

        if out == 'svg' then
            local temp_dir = getTempDir()
            local prefix = "file_" .. id .. "_"
            local file_node_path = joinPath(temp_dir, prefix .. "code_node_board.mjs")
            local file_svg_path = joinPath(temp_dir, prefix .. "board.svg")

            options.src_jxg = options.src_jxg:gsub("\\", "/")
            options.src_css = options.src_css:gsub("\\", "/")
            file_svg_path = file_svg_path:gsub("\\", "/")
            file_node_path = file_node_path:gsub("\\", "/")

            local import_js
            local browser
            local pdfexport

            if(options.dom ~= 'chrome') then
                import_js = string.format([[
import { chromium } from "playwright";
                ]])
                browser = string.format([[

async function main() {
    const browser = await chromium.launch({ headless: true });
    let context = await browser.newContext({
        viewport: { width: parseInt(width), height: parseInt(height) }
    });
    const page = await context.newPage();
                ]])
                pdfexport = string.format([[
    context = await browser.newContext({
        viewport: { width: parseInt(width), height: parseInt(height) }
    });
                ]])
            else
                import_js = string.format([[
import puppeteer from "puppeteer";
    ]])
                browser = string.format([[

async function main() {
        const browser = await puppeteer.launch({
            headless: "new",
            protocolTimeout: 60000,
            args: [
               '--disable-setuid-sandbox',
               '--disable-dev-shm-usage',
               '--disable-gpu',
               '--no-first-run',
               '--no-zygote',
               '--no-sandbox'
            ]
        });
        const page = await browser.newPage();
        await page.setViewport({width: parseInt(width), height: parseInt(height)});
                ]])
                pdfexport = string.format([[
        await page.setViewport({ width: Math.ceil(pdfWidthPx), height: Math.ceil(pdfHeightPx) });
                ]])
            end

            local content_node = import_js .. string.format([[

import path from 'path';
import fs from "fs";

let width = "%s";
let height = "%s";
let style = "%s";
let src_jxg = "%s";
let dom = "%s";
let src_mjx = "%s";
let src_css = "%s";
let uuid = "%s";
let unit = "%s";
let textwidth = "%s";
let svgFilename = "%s";
let reload = "%s";
let format = "%s";

            ]], options.width, options.height, options.style, options.src_jxg, options.dom, options.src_mjx, options.src_css, options.uuid, options.unit, options.textwidth, file_svg_path, options.reload, FORMAT) .. src_extra_js .. string.format([[

function getUnit(value) {
    const match = value.toString().match(/[a-z%%]+$/i);
    return match ? match[0] : '';
}
function getNumber(value) {
    const match = value.toString().match(/^[\d.]+/);
    return match ? parseFloat(match[0]) : 0;
}

function toPx(value) {
    const num = getNumber(value);
    switch(unit) {
        case "px": return num;
        case "em": return num * 16;       // 1em = 16px
        case "rem": return num * 16;
        case "pt": return num * (96/72);  // 1pt = 1/72in, 1in = 96px
        case "cm": return num * 37.795275591;
        case "mm": return num * 3.779527559;
        case "in": return num * 96;
        default: return num;
    }
}

let textUnit = getUnit(textwidth);
let textNum = getNumber(textwidth);
let widthNum = getNumber(width);
let heightNum = getNumber(height);

if (unit === "%%") {
    width = ((widthNum / 100) * textNum).toFixed(4);
    height = ((heightNum / 100) * textNum).toFixed(4);
    unit = textUnit;
}

            ]]) .. browser .. string.format([[

    await page.setContent(`
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <!-- Include MathJax -->
    <script id="MathJax-script" defer src="${src_mjx}"></script>
    <!-- Include JSXGraph -->
    <!--<script src="${src_jxg}"></script>-->
    <!-- Include CSS -->
    ${cssLinks(src_css_pre)}
    <style>
        @import url("${src_css}");
    </style>
    <style>
      html, body { margin: 0; padding: 0; width: 100%%; height: 100%%; }
      .jxgbox { border: none; }
    </style>
    ${cssLinks(src_css_post)}
  </head>
  <body>
    <div id="${uuid}" class="jxgbox" style="width: ${width}${unit}; height: ${height}${unit}; display: block; object-fit: fill; box-sizing: border-box; ${style};"></div>
  </body>
</html>
`);

    for (const src of src_jxg_pre) await page.addScriptTag({url: src});
    if (fs.existsSync(src_jxg)) {
        await page.addScriptTag({ path: path.resolve(src_jxg) });
    } else if (src_jxg.startsWith('http://') || src_jxg.startsWith('https://') || src_jxg.startsWith('file://')) {
        await page.addScriptTag({url: src_jxg});
    }
    for (const src of src_jxg_post) await page.addScriptTag({url: src});

    // BOARDID names the board's container everywhere in the code.
    await page.evaluate((uuid) => { window.BOARDID = uuid; }, uuid);
    await page.evaluate((uuid) => {
            ]]) .. jsxgraph .. string.format([[
    }, uuid);

    const svgContent = await page.evaluate((uuid) => {
        const board = Object.values(JXG.boards)
            .find(b => b.container === uuid);
        if (!board) return null;
        board.setAttribute({showNavigation: false});
        let text = board.create('text', [ board.getBoundingBox()[2], board.getBoundingBox()[3], 'Generated by JSXGraph'], {
            color: '#000',
            anchorX: 'right',
            anchorY: 'bottom',
            fontSize: 12,
            frozen: true,
            fixed: false,
            opacity: 0.2,
            cssstyle: 'padding: 3px;'
        });

        function decodeDataURI(dataURI) {
            const base64 = dataURI.split(',')[1];
            return decodeURIComponent(escape(window.atob(base64)));
        }
        return decodeDataURI(board.renderer.dumpToDataURI(false));
    }, uuid);

    const boardOptions = await page.evaluate((uuid) => {
        const board = Object.values(JXG.boards)
            .find(b => b.container === uuid);
        if (!board) return null;
        return {
            borderWidth: getComputedStyle(board.containerObj).borderWidth,
            borderRadius: getComputedStyle(board.containerObj).borderRadius
        }
    }, uuid);

    await page.waitForFunction(() => Object.values(JXG.boards).length > 0);
    await new Promise(r => setTimeout(r, 300));

    if (format === 'pdf' || format === 'latex') {
        const pdfWidthPx = toPx(width);
        const pdfHeightPx = toPx(height);

                ]]) .. pdfexport .. string.format([[

        let pdfFileName = svgFilename + ".pdf";
        await page.pdf({
            path: pdfFileName,
            width: pdfWidthPx + "px",
            height: pdfHeightPx + "px",
            printBackground: false,
            margin: { top: 0, right: 0, bottom: 0, left: 0 },
            preferCSSPageSize: true
        });
    } else {
        createSvg({
            innerContent: svgContent,
            width: parseFloat(width),
            height: parseFloat(height),
            unit: unit,
            svgFilename: svgFilename,
            backgroundColor: "none",
            borderWidth: parseFloat(boardOptions['borderWidth']),
            borderRadius: parseFloat(boardOptions['borderRadius'])
        });
    }
    await browser.close();
}

main().catch(console.error);


function parseSvgMeta(svgString) {
    if (!svgString || typeof svgString !== "string") {
        throw new Error("innerSvgContent is undefined or not a string.");
    }

    const viewBoxMatch = svgString.match(/viewBox="([^"]+)"/i);
    const widthMatch = svgString.match(/width="([^"]+)"/i);
    const heightMatch = svgString.match(/height="([^"]+)"/i);

    let vbX = 0, vbY = 0, vbW = 0, vbH = 0;

    if (viewBoxMatch) {
        const parts = viewBoxMatch[1].split(/\s+/).map(Number);
        [vbX, vbY, vbW, vbH] = parts;
    } else if (widthMatch && heightMatch) {
        vbW = parseFloat(widthMatch[1]);
        vbH = parseFloat(heightMatch[1]);
    } else {
        throw new Error("Inner SVG has no usable dimensions (no viewBox or width/height).");
    }

    return { vbX, vbY, vbW, vbH };
}

function stripOuterSvg(svgString) {
    return svgString
        .replace(/<\?xml.*?\?>/g, "")
        .replace(/<!DOCTYPE.*?>/g, "")
        .replace(/<svg[^>]*>/i, "")
        .replace(/<\/svg>/i, "");
}

function createSvg({
       innerContent,
       width,
       height,
       unit,            // "px", "em", "rem", "cm", "mm", "in", "pt"
       svgFilename,
       backgroundColor,
       borderWidth,     // in px
       borderRadius,    // in px
       padding = 0      // in px
    }) {
    const wNum = parseFloat(width);
    const hNum = parseFloat(height);
    const bw = parseFloat(borderWidth);
    const br = parseFloat(borderRadius);
    const p = parseFloat(padding);

    let factor = toPx(1);

    const svgWidthPx = wNum * factor + 2 * bw + 2 * p;
    const svgHeightPx = hNum * factor + 2 * bw + 2 * p;

    const svgContent = `
<svg
    width="${wNum}${unit}"
    height="${hNum}${unit}"
    viewBox="0 0 ${svgWidthPx} ${svgHeightPx}"
    xmlns="http://www.w3.org/2000/svg"
>
    <defs>
        <clipPath id="rounded-clip">
            <rect
                x="${bw/2}"
                y="${bw/2}"
                width="${svgWidthPx - bw}"
                height="${svgHeightPx - bw}"
                rx="${br}"
                ry="${br}"
            />
        </clipPath>
    </defs>

    <!-- Background -->
    <rect
        x="${bw/2}"
        y="${bw/2}"
        width="${svgWidthPx - bw}"
        height="${svgHeightPx - bw}"
        rx="${br}"
        ry="${br}"
        fill="${backgroundColor}"
    />

    <!-- Embedded SVG as Image -->

    <g clip-path="url(#rounded-clip)">
        <g transform="translate(${bw + p}, ${bw + p})">
            ${innerContent}
        </g>
    </g>
    <!-- Border -->
    <rect
        x="${bw/2}"
        y="${bw/2}"
        width="${svgWidthPx - bw}"
        height="${svgHeightPx - bw}"
        rx="${br}"
        ry="${br}"
        fill="none"
        stroke="#000000"
        stroke-width="${bw}"
    />
</svg>
`;

    fs.writeFileSync(svgFilename, `<?xml version="1.0" encoding="UTF-8"?>\n${svgContent}`);
}
            ]])

            ioWrite(file_node_path, content_node)

            local node_cmd = string.format('node "%s" "%s"', file_node_path, file_svg_path)

            static_start = static_start or os.time()
            local board_start = os.time()
            io.stderr:write(string.format("JSXGraph: exporting static board %d of %d ...\n", static_done + 1, static_total))
            runNode(node_cmd)
            static_done = static_done + 1
            io.stderr:write(string.format("JSXGraph: static board %d of %d done (%d%%, %d s, %d s in total)\n",
                static_done, static_total, math.floor(100 * static_done / math.max(static_total, 1)),
                os.time() - board_start, os.time() - static_start))

            local img

            if FORMAT == "pdf" or FORMAT == "latex" then
                img = pandoc.Image({}, file_svg_path .. ".pdf", "")
            else
                img = pandoc.Image({}, file_svg_path, "")
            end

            local svg_code = pandoc.Para({img})

            if options.echo then
                local codeBlock = pandoc.CodeBlock(content.text, {class='javascript'})
                return pandoc.Div({svg_code, codeBlock})
            else
                return svg_code
            end
        else

            if options.reload == true or options.reload == "true" then
                jsxgraph = jsxgraph .. string.format([[

const board%s = Object.values(JXG.boards) .find(b => b.container === %q);
board%s.setAttribute({ showReload: true });
board%s.reload = function() { window.location.reload(); };

                ]], options.uuid, options.uuid, options.uuid, options.uuid)
            end
            -- The code stands in an inline script. "</script" would end it, and after
            -- "<!--" a "<script" would hide its end tag, unless "-->" follows.
            jsxgraph = jsxgraph:gsub("</([Ss][Cc][Rr][Ii][Pp][Tt][%s/>])", "<\\/%1")
            if jsxgraph:find("<!--", 1, true) then jsxgraph = jsxgraph .. "\n//-->" end

            if not options.src_jxg:match("^http") or
               (options.src_css ~= '' and not options.src_css:match("^http")) then
                loadBase64Files()
            end
            if not options.src_jxg:match("^http") then options.src_jxg = JSXGRAPH_BASE64 end
            if options.src_css ~= '' and not options.src_css:match("^http") then options.src_css = CSS_BASE64 end

            local assessment_id = options.assessment_id or options.iframe_id or id
            if not GRAPH_EDITOR_JS then
                GRAPH_EDITOR_JS = ioRead(joinPath(extension_dir, "graph-editor.js"))
            end
            local assessment_bridge = string.format([[
(function () {
  'use strict';
  const protocol = 'jsxgraph-quarto-assessment';
  const version = 1;
  const assessmentId = %q;
  // BOARDID names the board's container everywhere in the board code (e.g.
  // document.getElementById(BOARDID)), not only in initBoard(BOARDID, ...).
  // Set here, so the board code is not changed ('use strict' stays first);
  // a window property, so page code may still declare its own BOARDID.
  window.BOARDID = %q;
  let currentRegistration = null;

  async function svgToPng(dataUri, board) {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('Could not render the JSXGraph board'));
      image.src = dataUri;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(board.canvasWidth || image.width || 800));
    canvas.height = Math.max(1, Math.round(board.canvasHeight || image.height || 600));
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  }

  function resolveBoard(spec) {
    if (spec && typeof spec.board === 'function') return spec.board();
    if (spec && spec.board) return spec.board;
    const boards = Object.values(JXG.boards || {});
    return boards.length ? boards[0] : null;
  }

  // The extension requires JSXGraph 1.14.2 or later and has no workarounds
  // for older versions (a src_jxg that loads one is used at the user's own risk).
  try {
    const v = String(JXG.version).split('.').map((n) => parseInt(n, 10));
    if (v[0] === 1 && (v[1] < 14 || (v[1] === 14 && v[2] < 2))) {
      console.warn('The jsxgraph Quarto extension requires JSXGraph 1.14.2 or later; this page loads ' + JXG.version + '.');
    }
  } catch (error) { /* no version to check */ }

  // JSXGraph's own ResizeObserver resizes each board with its container (a
  // tab or collapsed block shown, a narrower window), and since 1.14.2 a
  // board created while hidden gets the view its code asked for when shown.
  // One gap remains (still open in 1.14.2): on resizing, JSXGraph keeps a
  // keepaspectratio board's vertical extent and crops the sides when the
  // container gets narrower than the box. Such a board shows the whole view
  // its code, the user (zoom, pan) or initBoard set, fitted with one scale
  // and centred, as initBoard does; its home button (zoom100) shows the whole
  // initial box the same way.
  function fit(box, width, height) {  // keeps the direction of each axis
    const dx = box[2] - box[0], dy = box[1] - box[3];
    const scale = Math.min(width / Math.abs(dx), height / Math.abs(dy));
    const hx = Math.sign(dx) * width / (2 * scale), hy = Math.sign(dy) * height / (2 * scale);
    const cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
    return [cx - hx, cy + hy, cx + hx, cy - hy];
  }
  const finite = (box) => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite);
  function keepView(board) {
    const proto = JXG.Board.prototype;
    let view = board.attr.boundingbox.slice(), fitting = false;
    // A pan moves the origin. Save it at that point, before updateContainerDims
    // changes the canvas size or units. By resizeContainer the bounds can mix
    // the new width with the old scale, especially on the very first resize.
    board.on('boundingbox', () => {
      if (fitting) return;
      const box = board.getBoundingBox();
      if (finite(box)) view = box.slice();
    });
    board.setBoundingBox = function (box, keepaspectratio, setZoom) {
      if (fitting) return proto.setBoundingBox.apply(this, arguments);
      if (finite(box)) view = box.slice();
      fitting = true;
      try {
        // Fit the whole initial box on zoom100 (the navigation bar's home button).
        if (keepaspectratio && setZoom === 'reset' && box === this.attr.boundingbox &&
            this.canvasWidth > 0 && this.canvasHeight > 0) {
          proto.setBoundingBox.call(this, fit(view, this.canvasWidth, this.canvasHeight), false, 'reset');
          this.keepaspectratio = true;
        } else {
          proto.setBoundingBox.apply(this, arguments);
        }
      } finally { fitting = false; }
      return this;
    };
    board.resizeContainer = function (w, h, dontset, dontSetBoundingBox) {
      if (dontSetBoundingBox || !(w > 0 && h > 0) || !this.keepaspectratio) return proto.resizeContainer.apply(this, arguments);
      fitting = true;
      try {
        proto.resizeContainer.call(this, w, h, dontset, true);
        proto.setBoundingBox.call(this, fit(view, w, h), false, 'keep');  // keeps the zoom factors
        this.keepaspectratio = true;
      } finally { fitting = false; }
      return this;
    };
  }
  if (JXG.JSXGraph && typeof JXG.JSXGraph.initBoard === 'function') {
    const initBoard = JXG.JSXGraph.initBoard;
    JXG.JSXGraph.initBoard = function () {
      const board = initBoard.apply(this, arguments);
      try {
        if (board.keepaspectratio && !(board.attr.unitx || board.attr.unity)) keepView(board);
      } catch (error) { /* keep the board usable */ }
      return board;
    };
  }

  JXG.QuartoAssessment = {
    register(spec) {
      const registration = typeof spec === 'function' ? { response: spec } : spec;
      if (!registration || typeof registration.response !== 'function') {
        throw new TypeError('Assessment registration requires a response function');
      }
      currentRegistration = registration;
    }
  };

  window.addEventListener('message', async (event) => {
    const message = event.data;
    if (event.source !== window.parent || !message || message.protocol !== protocol ||
        message.version !== version || message.assessmentId !== assessmentId) return;
    // 'layout' is still accepted, but JSXGraph's own resize observer already
    // sizes the boards when the iframe is shown or resized: nothing to do.
    if (message.type === 'layout') return;
    if (message.type !== 'request') return;
    // Board code may register in a load handler: wait for the page's load
    // event (MathJax may still be loading), at most a few seconds.
    if (!currentRegistration && document.readyState !== 'complete') {
      await new Promise((resolve) => {
        window.addEventListener('load', resolve, {once: true});
        setTimeout(resolve, 3000);
      });
    }

    const registration = currentRegistration;
    const reply = {
      protocol,
      version,
      type: 'response',
      assessmentId,
      requestId: message.requestId
    };
    try {
      if (!registration) throw new Error('No JSXGraph assessment response is registered');
      const raw = await registration.response();
      const serialized = JSON.stringify(raw);
      reply.payload = JSON.parse(serialized);
      if (message.includeAI && registration.ai) {
        const aiSpec = registration.ai;
        const summary = typeof aiSpec.summary === 'function'
          ? await aiSpec.summary(JSON.parse(serialized))
          : aiSpec.summary;
        reply.ai = {};
        if (summary !== undefined) reply.ai.summary = summary;
        if (aiSpec.render) {
          const board = resolveBoard(registration);
          if (!board || !board.renderer || typeof board.renderer.dumpToDataURI !== 'function') {
            throw new Error('No renderable JSXGraph board is available');
          }
          reply.ai.image = await svgToPng(board.renderer.dumpToDataURI(false), board);
        }
      }
      window.parent.postMessage(reply, '*');
    } catch (error) {
      delete reply.payload;
      delete reply.ai;
      reply.error = error && error.message ? error.message : String(error);
      window.parent.postMessage(reply, '*');
    }
  });
})();
]], assessment_id, id)

            -- Optional synchronous pre-loader, run before the MathJax script
            local preload_tag = ''
            local preload_src = resolvePreloadSrc(options.src_mjx_preload)
            if preload_src then
                preload_tag = '<script src="' .. escapeHtmlAttribute(preload_src) .. '"></script>\n'
            end

            local icontent = string.format([[
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
%s<script id="MathJax-script" async src="%s"></script>
%s<script src="%s"></script>
%s<style>@import url("%s");</style>
<style>html,body{margin:0;padding:0;width:100%%;height:100%%;overflow:hidden;}.jxgbox{border:none;border-radius:0px;}</style>
%s</head>
<body>
<div id="%s" class="jxgbox" style="width:100%%;height:100%%;display:block;object-fit:fill;box-sizing:border-box;"></div>
<script>%s</script>
<script>%s</script>
<script>%s</script>
</body>
</html>]], preload_tag, options.src_mjx, src_extra.src_jxg_pre, options.src_jxg, src_extra.src_jxg_post .. src_extra.src_css_pre, options.src_css, src_extra.src_css_post, id, assessment_bridge, GRAPH_EDITOR_JS, jsxgraph)

            local jsx_b64 = 'data:text/html;base64,' .. quarto.base64.encode(icontent)
            local iframe = '<iframe src="'..jsx_b64..'" class="'..options.class..'" name="iframe'..id..'"'
            if options.unit == "%" then
                iframe = iframe .. ' style="width:'..options.width..options.unit..'; aspect-ratio:'..options.width..'/'..options.height..'; position:relative; margin:0; padding:0; display:block; z-index:1;'..options.style..';"'
            else
                iframe = iframe .. ' style="width:'..options.width..options.unit..'; height:'..options.height..options.unit..'; position:relative; margin:0; padding:0; display:block; z-index:1;'..options.style..';"'
            end
            iframe = iframe .. ' id="'..escapeHtmlAttribute(assessment_id)..'"'
            iframe = iframe..' sandbox="allow-scripts"></iframe>'

            local html_code = pandoc.RawBlock("html", iframe)
            if options.echo then
                local codeBlock = pandoc.CodeBlock(content.text, {class='javascript'})
                return pandoc.Div({html_code, codeBlock})
            else
                return html_code
            end
        end
    end

    return {CodeBlock = CodeBlock}
end

function Pandoc(doc)
    local manifest = joinPath(extension_dir, "upstream-runtime.json")
    local ok, runtime = pcall(quarto.json.decode, readBinary(manifest))
    local version = ok and type(runtime) == "table" and runtime.runtimeVersion
    if type(version) ~= "string" or not version:match("^%d+%.%d+%.%d+$") then
        failRender("Expected runtimeVersion in " .. manifest .. " to be an exact JSXGraph release (x.y.z)")
    end
    local cdn = "https://cdn.jsdelivr.net/npm/jsxgraph@" .. version .. "/distrib/"

    local options = {
        iframe_id = nil,
        assessment_id = nil,
        width = nil,
        height = nil,
        aspect_ratio = "1/1",
        out = 'js',
        dom = 'chrome',
        textwidth = '20cm',
        style = 'border:1px solid black; border-radius:10px;',
        class = '',
        echo = false,
        unit = 'px',
        reload = false,
        src_jxg = cdn .. "jsxgraphcore.js",
        src_css = cdn .. "jsxgraph.css",
        src_mjx = 'https://cdn.jsdelivr.net/npm/mathjax@4/tex-mml-svg.js'
    }

    local globalOptions = doc.meta["jsxgraph"]
    if type(globalOptions) == "table" then
        for k,v in pairs(globalOptions) do options[k] = pandoc.utils.stringify(v) end
    end

    -- Count the boards that will be exported statically, for the progress output
    doc:walk({CodeBlock = function(block)
        if block.classes:includes("jsxgraph") and
           (not quarto.doc.is_format("html") or (block.attributes.out or options.out) == 'svg') then
            static_total = static_total + 1
        end
    end})

    return doc:walk(renderJsxgraph(options))
end
