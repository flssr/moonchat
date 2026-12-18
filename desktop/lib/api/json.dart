/// Shared JSON container aliases replacing `dynamic` at serialization boundaries.
typedef JsonMap = Map<String, Object?>;
typedef JsonList = List<Object?>;

/// Returns [value] as a [JsonMap], or `null` when absent or not a map.
JsonMap? asJsonMap(Object? value) => value is JsonMap ? value : null;

/// Returns [value] as a [JsonList], or an empty list when absent or not a list.
JsonList asJsonList(Object? value) =>
    value is JsonList ? value : const <Object?>[];

/// Strict list-of-objects cast used at API response boundaries so malformed
/// payloads fail loudly instead of silently turning into empty collections.
List<JsonMap> jsonMapList(Object? value) =>
    ((value as JsonList?) ?? const <Object?>[]).cast<JsonMap>();
