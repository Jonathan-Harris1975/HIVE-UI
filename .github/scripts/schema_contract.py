"""Minimal JSON Schema validator for the evidence schema keyword subset.

The lifecycle evidence schema uses a small, stable keyword set. This helper
evaluates those keywords (including local $ref, allOf, and if/then/else) so
emitted records can be checked against the real schema without adding a runtime
dependency to the workflow.
"""
from __future__ import annotations

import re


def _resolve_ref(ref: str, root: dict) -> dict:
    if not ref.startswith("#/"):
        raise ValueError(f"unsupported JSON pointer: {ref}")
    node: object = root
    for raw in ref[2:].split("/"):
        part = raw.replace("~1", "/").replace("~0", "~")
        node = node[part]  # type: ignore[index]
    if not isinstance(node, dict):
        raise ValueError(f"unresolved JSON pointer: {ref}")
    return node


def _type_ok(value: object, name: str) -> bool:
    checks = {
        "object": lambda v: isinstance(v, dict),
        "array": lambda v: isinstance(v, list),
        "string": lambda v: isinstance(v, str),
        "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
        "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
        "boolean": lambda v: isinstance(v, bool),
        "null": lambda v: v is None,
    }
    check = checks.get(name)
    return check(value) if check is not None else False


def schema_errors(value: object, schema: dict, root: dict | None = None) -> list[str]:
    """Return human-readable validation errors for the supported keywords."""
    root = root if root is not None else schema
    if "$ref" in schema:
        return schema_errors(value, _resolve_ref(schema["$ref"], root), root)

    errors: list[str] = []
    types = schema.get("type")
    if types is not None:
        allowed = types if isinstance(types, list) else [types]
        if not any(_type_ok(value, item) for item in allowed):
            return [f"type: expected {allowed}, got {type(value).__name__}"]

    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"enum: {value!r} not in {schema['enum']!r}")
    if "const" in schema and value != schema["const"]:
        errors.append(f"const: expected {schema['const']!r}, got {value!r}")

    if isinstance(value, dict):
        for key in schema.get("required", []):
            if key not in value:
                errors.append(f"required: missing {key!r}")
        properties = schema.get("properties", {})
        additional = schema.get("additionalProperties", True)
        for key, subvalue in value.items():
            if key in properties:
                errors.extend(schema_errors(subvalue, properties[key], root))
            elif additional is False:
                errors.append(f"additionalProperties: unexpected {key!r}")
            elif isinstance(additional, dict):
                errors.extend(schema_errors(subvalue, additional, root))

    if isinstance(value, list):
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            errors.append(f"maxItems: {len(value)} > {schema['maxItems']}")
        items = schema.get("items")
        if isinstance(items, dict):
            for index, subvalue in enumerate(value):
                errors.extend(schema_errors(subvalue, items, root))

    if isinstance(value, str):
        if "minLength" in schema and len(value) < schema["minLength"]:
            errors.append(f"minLength: {len(value)} < {schema['minLength']}")
        if "pattern" in schema and not re.search(schema["pattern"], value):
            errors.append(f"pattern: {value!r} does not match {schema['pattern']!r}")

    if ("minimum" in schema and isinstance(value, (int, float))
            and not isinstance(value, bool) and value < schema["minimum"]):
        errors.append(f"minimum: {value} < {schema['minimum']}")

    for keyword in ("allOf", "anyOf", "oneOf"):
        if keyword not in schema:
            continue
        branches = schema[keyword]
        if keyword == "allOf":
            for branch in branches:
                errors.extend(schema_errors(value, branch, root))
        elif keyword == "anyOf":
            if not any(not schema_errors(value, branch, root) for branch in branches):
                errors.append(f"{keyword}: no branch matched")
        else:
            matches = sum(1 for branch in branches if not schema_errors(value, branch, root))
            if matches != 1:
                errors.append(f"{keyword}: {matches} branches matched")

    if "if" in schema:
        if not schema_errors(value, schema["if"], root):
            if "then" in schema:
                errors.extend(schema_errors(value, schema["then"], root))
        elif "else" in schema:
            errors.extend(schema_errors(value, schema["else"], root))

    return errors