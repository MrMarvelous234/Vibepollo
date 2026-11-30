/**
 * @file tests/unit/test_client_override_profile_policy.cpp
 * @brief Unit tests for the limits and name rules of named client override profiles.
 */

#include <gtest/gtest.h>

#include <string>

#include <src/client_override_profile_policy.h>

namespace profile_policy = nvhttp::override_profile_policy;

TEST(ClientOverrideProfilePolicyTest, LimitsMatchTheDocumentedValues) {
  EXPECT_EQ(profile_policy::max_profiles, 16U);
  EXPECT_EQ(profile_policy::max_name_bytes, 64U);
}

TEST(ClientOverrideProfilePolicyTest, AcceptsOrdinaryNames) {
  EXPECT_TRUE(profile_policy::valid_name("Quiet"));
  EXPECT_TRUE(profile_policy::valid_name("x"));
  EXPECT_TRUE(profile_policy::valid_name("Two words"));
  EXPECT_TRUE(profile_policy::valid_name("4K / HDR (low latency)"));
  EXPECT_TRUE(profile_policy::valid_name("caf\xc3\xa9"));
}

TEST(ClientOverrideProfilePolicyTest, RejectsEmptyAndOverlongNames) {
  EXPECT_FALSE(profile_policy::valid_name(""));
  EXPECT_TRUE(profile_policy::valid_name(std::string(profile_policy::max_name_bytes, 'x')));
  EXPECT_FALSE(profile_policy::valid_name(std::string(profile_policy::max_name_bytes + 1, 'x')));
}

TEST(ClientOverrideProfilePolicyTest, MeasuresTheLengthInBytes) {
  std::string at_limit;
  for (std::size_t i = 0; i < profile_policy::max_name_bytes / 2; ++i) {
    at_limit += "\xc3\xa9";
  }
  EXPECT_TRUE(profile_policy::valid_name(at_limit));
  EXPECT_FALSE(profile_policy::valid_name(at_limit + "\xc3\xa9"));
}

TEST(ClientOverrideProfilePolicyTest, RejectsNamesThatDifferFromTheirTrimmedForm) {
  EXPECT_FALSE(profile_policy::valid_name(" Quiet"));
  EXPECT_FALSE(profile_policy::valid_name("Quiet "));
  EXPECT_FALSE(profile_policy::valid_name(" "));
  EXPECT_FALSE(profile_policy::valid_name("   "));
  EXPECT_TRUE(profile_policy::valid_name("Qu iet"));
}

TEST(ClientOverrideProfilePolicyTest, RejectsControlCharactersAnywhere) {
  EXPECT_FALSE(profile_policy::valid_name(std::string("Qu\0iet", 6)));
  for (int control = 0; control < 0x20; ++control) {
    const auto character = static_cast<char>(control);
    EXPECT_FALSE(profile_policy::valid_name(std::string("a") + character + "b")) << control;
    EXPECT_FALSE(profile_policy::valid_name(std::string(1, character) + "ab")) << control;
    EXPECT_FALSE(profile_policy::valid_name("ab" + std::string(1, character))) << control;
  }
  EXPECT_FALSE(profile_policy::valid_name("a\x7f" "b"));
  EXPECT_FALSE(profile_policy::valid_name("\x7f"));
  // Bytes from 0x80 upward belong to multi-byte characters and are not control characters.
  EXPECT_TRUE(profile_policy::valid_name("a\xc2\x80" "b"));
}
