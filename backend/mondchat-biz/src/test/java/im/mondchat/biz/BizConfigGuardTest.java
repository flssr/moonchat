package im.mondchat.biz;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import javax.xml.parsers.DocumentBuilderFactory;
import org.junit.jupiter.api.Test;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;
import org.yaml.snakeyaml.Yaml;

class BizConfigGuardTest {

    private static final Path RESOURCES_DIR = Path.of("src/main/resources");
    private static final Path MAIN_JAVA_DIR = Path.of("src/main/java");

    private static final Set<String> SECRET_KEY_TOKENS = Set.of(
            "secret",
            "password",
            "passwd",
            "pepper",
            "ekey",
            "privatekey",
            "apikey",
            "credential",
            "token",
            "passphrase");

    private static final List<String> SAFE_KEY_SUFFIXES = List.of(
            "-ttl",
            "-timeout",
            "-seconds",
            "-ms",
            "-minutes",
            "-hours",
            "-days",
            "-header",
            "-name",
            "-prefix",
            "-length",
            "-bytes",
            "-limit",
            "-count",
            "-enabled",
            "-mode",
            "-issuer",
            "-audience");

    private static final List<String> SQL_LOGGERS = List.of(
            "root",
            "im.mondchat.biz.mapper",
            "im.mondchat.biz.entity",
            "org.apache.ibatis",
            "com.baomidou",
            "java.sql",
            "org.springframework.jdbc");

    private static final Set<String> VERBOSE_LEVELS = Set.of("debug", "trace", "all");

    private static final Pattern VALUE_ANNOTATION =
            Pattern.compile("@Value\\s*\\(\\s*(?:value\\s*=\\s*)?\"([^\"]*)\"\\s*\\)");

    private static final Pattern PLACEHOLDER_NAME = Pattern.compile("^\\$\\{([^:}]+)");

    private static final List<String> FORBIDDEN_PRIVATE_LITERALS =
            List.of("moonchat-flssr", "api.mondchat.com", "@mondchat.com", "oss-cn-beijing.aliyuncs.com");

    @Test
    void application_configs_have_no_secret_defaults_or_sql_parameter_logging() throws IOException {
        List<String> violations = new ArrayList<>();
        try (Stream<Path> files = Files.list(RESOURCES_DIR)) {
            List<Path> ymlFiles = files.filter(Files::isRegularFile)
                    .filter(p -> {
                        String name = p.getFileName().toString();
                        return name.startsWith("application") && (name.endsWith(".yml") || name.endsWith(".yaml"));
                    })
                    .sorted()
                    .toList();
            assertFalse(ymlFiles.isEmpty(), "Expected at least one application*.yml under " + RESOURCES_DIR);

            Yaml yaml = new Yaml();
            for (Path file : ymlFiles) {
                try (InputStream in = Files.newInputStream(file)) {
                    int docIndex = 0;
                    for (Object doc : yaml.loadAll(in)) {
                        if (doc instanceof Map<?, ?> map) {
                            // Validate each YAML document independently so a later document cannot mask an earlier
                            // secret.
                            Map<String, String> flat = new LinkedHashMap<>();
                            flatten("", map, flat);
                            String label = docIndex == 0
                                    ? file.getFileName().toString()
                                    : file.getFileName() + "[doc " + docIndex + "]";
                            checkFlattenedConfig(label, flat, violations);
                        }
                        docIndex++;
                    }
                }
            }
        }

        assertTrue(violations.isEmpty(), () -> "Config guard violations:\n" + String.join("\n", violations));
    }

    @Test
    void logback_configs_do_not_enable_sql_parameter_logging() throws Exception {
        List<String> violations = new ArrayList<>();
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);

        try (Stream<Path> files = Files.list(RESOURCES_DIR)) {
            List<Path> xmlFiles = files.filter(Files::isRegularFile)
                    .filter(p -> {
                        String name = p.getFileName().toString();
                        return name.startsWith("logback") && name.endsWith(".xml");
                    })
                    .sorted()
                    .toList();
            for (Path file : xmlFiles) {
                Document doc = factory.newDocumentBuilder().parse(file.toFile());
                NodeList roots = doc.getElementsByTagName("root");
                for (int i = 0; i < roots.getLength(); i++) {
                    Element el = (Element) roots.item(i);
                    String level = el.getAttribute("level").trim();
                    if (isVerboseLevel(level, true)) {
                        violations.add(file.getFileName()
                                + ": <root level=\""
                                + level
                                + "\"> enables MyBatis SQL parameter logging; set level to info or higher.");
                    }
                }
                NodeList loggers = doc.getElementsByTagName("logger");
                for (int i = 0; i < loggers.getLength(); i++) {
                    Element el = (Element) loggers.item(i);
                    String name = el.getAttribute("name").trim();
                    String level = el.getAttribute("level").trim();
                    if (isSqlLogger(name) && isVerboseLevel(level, true)) {
                        violations.add(file.getFileName()
                                + ": <logger name=\""
                                + name
                                + "\" level=\""
                                + level
                                + "\"> must not log plaintext SQL parameters.");
                    }
                }
            }
        }

        assertTrue(violations.isEmpty(), () -> "Logback guard violations:\n" + String.join("\n", violations));
    }

    @Test
    void value_annotations_have_no_secret_defaults() throws IOException {
        List<String> violations = new ArrayList<>();
        try (Stream<Path> files = Files.walk(MAIN_JAVA_DIR)) {
            for (Path file :
                    files.filter(p -> p.toString().endsWith(".java")).sorted().toList()) {
                String content = Files.readString(file, StandardCharsets.UTF_8);
                Matcher matcher = VALUE_ANNOTATION.matcher(content);
                while (matcher.find()) {
                    String expr = matcher.group(1).trim();
                    Matcher nameMatcher = PLACEHOLDER_NAME.matcher(expr);
                    if (nameMatcher.find()) {
                        String key = nameMatcher.group(1).trim();
                        if (isSecretKey(key) && hasNonEmptyDefaultOrLiteral(expr)) {
                            violations.add(MAIN_JAVA_DIR.relativize(file)
                                    + ": @Value for secret key '"
                                    + key
                                    + "' must not specify a non-empty default; inject via environment variable.");
                        }
                    }
                }
            }
        }

        assertTrue(violations.isEmpty(), () -> "@Value guard violations:\n" + String.join("\n", violations));
    }

    @Test
    void main_sources_and_application_configs_have_no_private_resource_literals() throws IOException {
        List<String> violations = new ArrayList<>();
        try (Stream<Path> files = Files.list(RESOURCES_DIR)) {
            List<Path> ymlFiles = files.filter(Files::isRegularFile)
                    .filter(p -> {
                        String name = p.getFileName().toString();
                        return name.startsWith("application") && (name.endsWith(".yml") || name.endsWith(".yaml"));
                    })
                    .sorted()
                    .toList();
            for (Path file : ymlFiles) {
                collectForbiddenLiterals(file, violations);
            }
        }
        try (Stream<Path> files = Files.walk(MAIN_JAVA_DIR)) {
            List<Path> javaFiles =
                    files.filter(p -> p.toString().endsWith(".java")).sorted().toList();
            for (Path file : javaFiles) {
                collectForbiddenLiterals(file, violations);
            }
        }

        assertTrue(
                violations.isEmpty(), () -> "Private resource literal violations:\n" + String.join("\n", violations));
    }

    private static void collectForbiddenLiterals(Path file, List<String> violations) throws IOException {
        List<String> lines = Files.readAllLines(file, StandardCharsets.UTF_8);
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            for (String literal : FORBIDDEN_PRIVATE_LITERALS) {
                if (line.contains(literal)) {
                    violations.add(file + ":" + (i + 1) + " contains forbidden literal '" + literal + "'.");
                }
            }
        }
    }

    @Test
    void forbidden_literal_guard_detects_private_literals() throws IOException {
        Path tempFile = Files.createTempFile("biz-config-guard", ".java");
        try {
            Files.writeString(
                    tempFile,
                    "String host = \"api.mondchat.com\";\nString mail = \"noreply@mondchat.com\";\n",
                    StandardCharsets.UTF_8);
            List<String> violations = new ArrayList<>();
            collectForbiddenLiterals(tempFile, violations);
            assertTrue(violations.stream().anyMatch(v -> v.contains("api.mondchat.com")));
            assertTrue(violations.stream().anyMatch(v -> v.contains("@mondchat.com")));
        } finally {
            Files.deleteIfExists(tempFile);
        }
    }

    @Test
    void placeholder_parser_distinguishes_empty_and_non_empty_defaults() {
        assertFalse(hasNonEmptyDefaultOrLiteral("${MONDCHAT_AUTH_JWT_SECRET}"));
        assertFalse(hasNonEmptyDefaultOrLiteral("${MONDCHAT_MAIL_PASSWORD:}"));
        assertFalse(hasNonEmptyDefaultOrLiteral("${MONDCHAT_OSS_ACCESS_KEY_SECRET:${OSS_ACCESS_KEY_SECRET:}}"));
        assertFalse(hasNonEmptyDefaultOrLiteral(""));
        assertTrue(hasNonEmptyDefaultOrLiteral("hardcoded-secret"));
        assertTrue(hasNonEmptyDefaultOrLiteral("${MONDCHAT_AUTH_JWT_SECRET:dev-only}"));
        assertTrue(hasNonEmptyDefaultOrLiteral("${MONDCHAT_OSS_ACCESS_KEY_SECRET:${OSS_ACCESS_KEY_SECRET:fallback}}"));
        assertTrue(hasNonEmptyDefaultOrLiteral("prefix-${MONDCHAT_AUTH_JWT_SECRET}"));

        assertFalse(isSecretKey("JWT_SECRET_TTL"));
        assertFalse(isSecretKey("TOKEN_TIMEOUT_SECONDS"));
        assertFalse(isSecretKey("AUTH_PASSWORD_LIMIT"));
        assertTrue(isSecretKey("JWT_SECRET"));

        assertTrue(isVerboseLevel("${LOG_LEVEL:-DEBUG}", true));
        assertTrue(isVerboseLevel("${LOG_LEVEL:-trace}", true));
        assertFalse(isVerboseLevel("${LOG_LEVEL:-INFO}", true));
        assertTrue(isVerboseLevel("${LOG_LEVEL:DEBUG}", false));
    }

    @Test
    void config_checks_catch_multi_doc_shadowing_and_camel_case_log_impl() {
        String multiDoc =
                "mondchat:\n  auth:\n    jwt-secret: leaked\n---\nmondchat:\n  auth:\n    jwt-secret: ${JWT_SECRET}\n";
        List<String> violations = new ArrayList<>();
        Yaml yaml = new Yaml();
        int idx = 0;
        for (Object doc : yaml.loadAll(multiDoc)) {
            if (doc instanceof Map<?, ?> map) {
                Map<String, String> flat = new LinkedHashMap<>();
                flatten("", map, flat);
                checkFlattenedConfig("application.yml[doc " + idx + "]", flat, violations);
            }
            idx++;
        }
        assertTrue(violations.stream().anyMatch(v -> v.contains("doc 0") && v.contains("jwt-secret")));

        List<String> logViolations = new ArrayList<>();
        checkFlattenedConfig(
                "application.yml",
                Map.of(
                        "mybatis-plus.configuration.logImpl",
                        "${LOG_IMPL:org.apache.ibatis.logging.stdout.StdOutImpl}",
                        "mybatis.configuration.log-impl",
                        "${LOG_IMPL:}"),
                logViolations);
        assertTrue(logViolations.size() == 1 && logViolations.getFirst().contains("logImpl"));
    }

    private static void checkFlattenedConfig(String fileName, Map<String, String> flat, List<String> violations) {
        for (Map.Entry<String, String> entry : flat.entrySet()) {
            String key = entry.getKey();
            String value = entry.getValue();
            if (isSecretKey(key) && hasNonEmptyDefaultOrLiteral(value)) {
                violations.add(fileName
                        + ": secret key '"
                        + key
                        + "' must not define a plaintext or non-empty default; pass it via environment variable.");
            }
            String normalizedKey = key.replace("-", "").replace("_", "").toLowerCase(Locale.ROOT);
            if (normalizedKey.equals("mybatisplus.configuration.logimpl")
                    || normalizedKey.equals("mybatis.configuration.logimpl")) {
                String resolved = extractDefaultLiteral(value, false).trim();
                if (!resolved.isBlank() && !resolved.endsWith("NoLoggingImpl")) {
                    violations.add(fileName
                            + ": '"
                            + key
                            + "' must not enable MyBatis SQL logging ("
                            + value
                            + "); remove it or use NoLoggingImpl.");
                }
            }
            if (key.startsWith("logging.level.")) {
                String logger = key.substring("logging.level.".length());
                if (isSqlLogger(logger) && isVerboseLevel(value, false)) {
                    violations.add(fileName
                            + ": '"
                            + key
                            + "' must not default to "
                            + value
                            + " (logs plaintext SQL parameters).");
                }
            }
        }
    }

    private static void flatten(String prefix, Map<?, ?> map, Map<String, String> out) {
        for (Map.Entry<?, ?> entry : map.entrySet()) {
            String key = prefix.isEmpty() ? String.valueOf(entry.getKey()) : prefix + "." + entry.getKey();
            Object value = entry.getValue();
            if (value instanceof Map<?, ?> nested) {
                flatten(key, nested, out);
            } else if (value != null) {
                out.put(key, String.valueOf(value).trim());
            }
        }
    }

    private static boolean isSecretKey(String fullKey) {
        String lower = fullKey.toLowerCase(Locale.ROOT);
        String hyphenated = lower.replace('_', '-');
        for (String suffix : SAFE_KEY_SUFFIXES) {
            if (hyphenated.endsWith(suffix)) {
                return false;
            }
        }
        String leaf = lower.contains(".") ? lower.substring(lower.lastIndexOf('.') + 1) : lower;
        String compact = leaf.replace("-", "").replace("_", "");
        for (String token : SECRET_KEY_TOKENS) {
            if (compact.equals(token) || compact.endsWith(token) || leaf.contains(token)) {
                return true;
            }
        }
        return false;
    }

    private static boolean isSqlLogger(String logger) {
        String lower = logger.toLowerCase(Locale.ROOT);
        for (String target : SQL_LOGGERS) {
            if (lower.equals(target) || lower.startsWith(target + ".")) {
                return true;
            }
        }
        return false;
    }

    private static boolean isVerboseLevel(String raw, boolean allowLogbackDashDefault) {
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) {
            return false;
        }
        String resolved = extractDefaultLiteral(trimmed, allowLogbackDashDefault);
        return VERBOSE_LEVELS.contains(resolved.toLowerCase(Locale.ROOT));
    }

    private static String extractDefaultLiteral(String raw, boolean allowLogbackDashDefault) {
        if (!isSinglePlaceholder(raw)) {
            return raw;
        }
        String inner = raw.substring(2, raw.length() - 1);
        int colon = indexOfTopLevelColon(inner);
        if (colon < 0) {
            return "";
        }
        String fallback = inner.substring(colon + 1);
        if (allowLogbackDashDefault && fallback.startsWith("-")) {
            fallback = fallback.substring(1);
        }
        return extractDefaultLiteral(fallback.trim(), allowLogbackDashDefault);
    }

    private static boolean hasNonEmptyDefaultOrLiteral(String raw) {
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) {
            return false;
        }
        if (!isSinglePlaceholder(trimmed)) {
            return true;
        }
        String inner = trimmed.substring(2, trimmed.length() - 1);
        int colon = indexOfTopLevelColon(inner);
        if (colon < 0) {
            return false;
        }
        return hasNonEmptyDefaultOrLiteral(inner.substring(colon + 1));
    }

    private static boolean isSinglePlaceholder(String s) {
        if (!s.startsWith("${") || !s.endsWith("}")) {
            return false;
        }
        int depth = 0;
        for (int i = 0; i < s.length(); i++) {
            if (s.charAt(i) == '$' && i + 1 < s.length() && s.charAt(i + 1) == '{') {
                depth++;
                i++;
            } else if (s.charAt(i) == '}') {
                depth--;
                if (depth == 0 && i < s.length() - 1) {
                    return false;
                }
            }
        }
        return depth == 0;
    }

    private static int indexOfTopLevelColon(String s) {
        int depth = 0;
        for (int i = 0; i < s.length(); i++) {
            if (s.charAt(i) == '$' && i + 1 < s.length() && s.charAt(i + 1) == '{') {
                depth++;
                i++;
            } else if (s.charAt(i) == '}') {
                depth--;
            } else if (s.charAt(i) == ':' && depth == 0) {
                return i;
            }
        }
        return -1;
    }
}
