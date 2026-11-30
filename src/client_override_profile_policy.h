/**
 * @file src/client_override_profile_policy.h
 * @brief Limits and name rules for a paired client's named override profiles.
 */
#pragma once

#include <cstddef>
#include <string_view>

namespace nvhttp::override_profile_policy {
  inline constexpr std::size_t max_profiles = 16;
  inline constexpr std::size_t max_name_bytes = 64;

  // The name is stored and compared byte for byte, so it must already be in
  // trimmed form. Every ASCII whitespace character except the space is a control
  // character, which leaves the two ends of the name to check against the space.
  inline bool valid_name(std::string_view name) {
    if (name.empty() || name.size() > max_name_bytes) return false;
    for (const char character : name) {
      const auto byte = static_cast<unsigned char>(character);
      if (byte < 0x20 || byte == 0x7f) return false;
    }
    return name.front() != ' ' && name.back() != ' ';
  }
}  // namespace nvhttp::override_profile_policy
