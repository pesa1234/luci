include $(TOPDIR)/rules.mk

LUCI_TITLE:=Status and LTE bands of the Quectel EC200A-EU modem
LUCI_DESCRIPTION:=LuCI pages with the status of the modem and the LTE bands it may use.
LUCI_DEPENDS:=+luci-base +kuwfi-modem
LUCI_PKGARCH:=all

PKG_NAME:=luci-app-kuwfi-modem
PKG_VERSION:=20261231
PKG_RELEASE:=1

PKG_MAINTAINER:=Andrea Pesaresi
PKG_LICENSE:=MIT

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
