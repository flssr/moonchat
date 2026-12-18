package im.mondchat.dispatch;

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
import org.junit.jupiter.api.Test;
import org.yaml.snakeyaml.Yaml;

class DispatchConfigGuardTest {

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

    private static final Pattern VALUE_ANNOTATION =
            Pattern.compile("@Value\\s*\\(\\s*(?:value\\s*=\\s*)?\"([^\"]*)\"\\s*\\)");
    private static final Pattern PLACEHOLDER_NAME = Pattern.compile("^\\$\\{([^:}]+)");

    @Test
    void dispatch_application_configs_have_no_secret_defaults() throws IOException {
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
                            Map<String, String> flat = new LinkedHashMap<>();
                            flatten("", map, flat);
                            String label = docIndex == 0
                                    ? file.getFileName().toString()
                                    : file.getFileName() + "[doc " + docIndex + "]";
                            for (Map.Entry<String, String> entry : flat.entrySet()) {
                                if (isSecretKey(entry.getKey()) && hasNonEmptyDefaultOrLiteral(entry.getValue())) {
                                    violations.add(label
                                            + ": secret key '"
                                            + entry.getKey()
                                            + "' must not define a plaintext or non-empty default.");
                                }
                            }
                        }
                        docIndex++;
                    }
                }
            }
        }
        assertTrue(violations.isEmpty(), () -> "Dispatch config violations:\n" + String.join("\n", violations));
    }

    @Test
    void dispatch_value_annotations_have_no_secret_defaults() throws IOException {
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
                                    + "' must not specify a non-empty default.");
                        }
                    }
                }
            }
        }
        assertTrue(violations.isEmpty(), () -> "Dispatch @Value violations:\n" + String.join("\n", violations));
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

    private static boolean hasNonEmptyDefaultOrLiteral(String raw) {
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) {
            return false;
        }
        if (!trimmed.startsWith("${") || !trimmed.endsWith("}")) {
            return true;
        }
        int depth = 0;
        int colon = -1;
        for (int i = 0; i < trimmed.length(); i++) {
            if (trimmed.charAt(i) == '$' && i + 1 < trimmed.length() && trimmed.charAt(i + 1) == '{') {
                depth++;
                i++;
            } else if (trimmed.charAt(i) == '}') {
                depth--;
                if (depth == 0 && i < trimmed.length() - 1) {
                    return true;
                }
            } else if (trimmed.charAt(i) == ':' && depth == 1 && colon < 0) {
                colon = i;
            }
        }
        if (depth != 0) {
            return true;
        }
        return colon >= 0 && hasNonEmptyDefaultOrLiteral(trimmed.substring(colon + 1, trimmed.length() - 1));
    }
}
